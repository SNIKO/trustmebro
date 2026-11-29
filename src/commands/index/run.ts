import path from "node:path";

import type { LanguageModel } from "ai";
import YAML from "yaml";

import { type Config, type DomainConfig, loadConfig, type SourceId } from "../../config.js";
import { type ContentEngine, createContentEngine, type DomainEntry } from "../../content/index.js";
import { buildSources } from "../../sources/index.js";
import type { Source, SourceContext } from "../../sources/types.js";
import { createDashboardSession, type DashboardHost, startDashboardHost } from "../../ui/dashboard/index.js";
import { noopProgressReporter, type ProgressReporter } from "../../ui/events.js";
import {
	createLogger,
	formatLogRecord,
	type LogReporter,
	resetLogReporter,
	setLogReporter,
} from "../../utils/logger.js";

const log = createLogger("index");

export interface IndexCommandFlags {
	workspacePath?: string;
	debug?: boolean;
}

type TagSchema = Array<{
	name: string;
	type: string;
	description: string;
	enumValues: string[] | null;
}>;

type ProviderFactory = (opts: Record<string, unknown>) => (model: string) => LanguageModel;
type PublisherTask = { publisherId: string; context: SourceContext };
type PublisherError = { sourceId: SourceId; publisherId: string; error: unknown };
type SourceRun = { source: Source; publishers: PublisherTask[] };
type PublisherRegistration = { domain: string; sourceId: SourceId; publisher: string };
type DashboardRuntime = { progress: ProgressReporter; host?: DashboardHost };

type RunContext = {
	config: Config;
	workspacePath: string;
	engine: ContentEngine;
	model: LanguageModel;
};

export async function index(flags: IndexCommandFlags): Promise<void> {
	setLogReporter(createConsoleLogReporter(flags.debug === true));

	try {
		await runIndex(flags);
	} finally {
		resetLogReporter();
	}
}

async function runIndex(flags: IndexCommandFlags): Promise<void> {
	const workspacePath = flags.workspacePath ?? ".";
	const config = await loadConfig(path.join(workspacePath, "config.yaml"));
	const sources = buildSources();
	if (
		!sources.some((source) => source.sourceId === "youtube") &&
		config.domains.some((domain) => getEnabledPublishers("youtube", domain, config).length > 0)
	) {
		log.warn("Skipping YouTube: yt-dlp --version failed. Install yt-dlp and ensure it is on PATH.");
	}
	const domains = config.domains.map((domain) => buildDomainEntry(domain, workspacePath));
	const publishers = buildPublisherRegistrations(sources, config);
	const dashboard = await createDashboardRuntime(domains, publishers);
	let engine: ContentEngine | undefined;

	try {
		emitPublisherRows(publishers, dashboard.progress);

		const model = await resolveModel(config);
		engine = createEngine(sources, config, workspacePath, model, dashboard.progress);
		await engine.start();

		const context: RunContext = { config, workspacePath, engine, model };
		const sourceRuns = buildSourceRuns(sources, context);
		if (sourceRuns.length === 0) {
			log.warn("No sources configured.");
			return;
		}

		log.info(`Running ${sourceRuns.length} source loop(s) across ${config.domains.length} domain(s).`);
		await checkAuthentication(
			sourceRuns.map(({ source }) => source),
			workspacePath,
		);
		await Promise.all(sourceRuns.map((sourceRun) => runSourceLoop(sourceRun, config, dashboard.progress)));
	} finally {
		try {
			if (engine) await engine.stop();
		} finally {
			await stopDashboardHost(dashboard.host);
		}
	}
}

async function createDashboardRuntime(
	domains: DomainEntry[],
	publishers: PublisherRegistration[],
): Promise<DashboardRuntime> {
	if (!isInteractiveTerminal()) return { progress: noopProgressReporter };

	const session = createDashboardSession({ domains, publishers });
	try {
		await session.initialize();
		const host = await startDashboardHost(session);
		log.info(`Index dashboard: ${host.url}`);
		return { progress: session.progress, host };
	} catch (error) {
		log.warn(`Dashboard unavailable; continuing with console output. ${formatError(error)}`);
		return { progress: session.progress };
	}
}

async function stopDashboardHost(host: DashboardHost | undefined): Promise<void> {
	if (!host) return;
	try {
		await host.stop();
	} catch (error) {
		log.warn(`Could not stop dashboard host: ${formatError(error)}`);
	}
}

async function resolveModel(config: Config): Promise<LanguageModel> {
	const { provider, model, options } = config.indexing.model;
	const providerModule = await import(provider);
	const entry = Object.entries(providerModule).find(
		(pair): pair is [string, ProviderFactory] => /^create[A-Z]/.test(pair[0]) && isProviderFactory(pair[1]),
	);
	if (!entry) throw new Error(`No provider factory found in ${provider}`);
	return entry[1](resolveEnvVars(options ?? {}))(model);
}

function createEngine(
	sources: Source[],
	config: Config,
	workspacePath: string,
	model: LanguageModel,
	progress: ProgressReporter,
): ContentEngine {
	return createContentEngine({
		domains: config.domains.map((domain) => buildDomainEntry(domain, workspacePath)),
		model,
		queueDir: path.resolve(workspacePath, ".trustmebro", "queue", "enrichment"),
		workers: config.indexing.workers,
		customPrompts: buildCustomPrompts(sources, config.domains),
		progress,
	});
}

function buildDomainEntry(domain: DomainConfig, workspacePath: string): DomainEntry {
	return {
		name: domain.name,
		description: domain.description,
		contentDir: path.resolve(workspacePath, domain.contentDir),
		tagSchema: YAML.stringify(buildTagSchema(domain)),
	};
}

function buildTagSchema(domain: DomainConfig): TagSchema {
	return Object.entries(domain.tags).map(([name, entry]) => ({
		name,
		type: entry.type,
		description: entry.description ?? "",
		enumValues: entry.type === "enum" || entry.type === "enum[]" ? entry.values : null,
	}));
}

function buildCustomPrompts(sources: Source[], domains: DomainConfig[]): Record<string, string> {
	const prompts: Record<string, string> = {};

	for (const domain of domains) {
		const tagSchemaJson = JSON.stringify(buildTagSchema(domain), null, 2);
		for (const source of sources) {
			const prompt = source.getProcessingPrompt?.(domain.description, tagSchemaJson);
			if (prompt) prompts[`${domain.name}/${source.sourceId}`] = prompt;
		}
	}

	return prompts;
}

function buildPublisherRegistrations(sources: Source[], config: Config): PublisherRegistration[] {
	const publishers: PublisherRegistration[] = [];

	for (const domain of config.domains) {
		for (const source of sources) {
			for (const publisher of getEnabledPublishers(source.sourceId, domain, config)) {
				publishers.push({ domain: domain.name, sourceId: source.sourceId, publisher });
			}
		}
	}

	return publishers;
}

function buildSourceRuns(sources: Source[], context: RunContext): SourceRun[] {
	const runMap = new Map<SourceId, SourceRun>();

	for (const domain of context.config.domains) {
		const sourceContext: SourceContext = { ...context, domainConfig: domain, domain: domain.name };
		for (const source of sources) addSourcePublishers(runMap, source, sourceContext);
	}

	return [...runMap.values()];
}

function emitPublisherRows(publishers: PublisherRegistration[], progress: ProgressReporter): void {
	for (const publisher of publishers) progress.emit({ type: "publisher-register", ...publisher });
}

function addSourcePublishers(runMap: Map<SourceId, SourceRun>, source: Source, context: SourceContext): void {
	const publisherIds = getEnabledPublishers(source.sourceId, context.domainConfig, context.config);
	if (publisherIds.length === 0) return;

	const publishers = publisherIds.map((publisherId) => ({ publisherId, context }));
	const existing = runMap.get(source.sourceId);
	if (existing) existing.publishers.push(...publishers);
	else runMap.set(source.sourceId, { source, publishers });
}

function getEnabledPublishers(sourceId: SourceId, domain: DomainConfig, config: Config): string[] {
	if (config.sources[sourceId].enabled === false) return [];

	const sourceConfig = domain.sources[sourceId];
	if (!sourceConfig || sourceConfig.enabled === false) return [];
	return sourceConfig.publishers;
}

async function checkAuthentication(sources: Source[], workspacePath: string): Promise<void> {
	for (const source of sources) {
		if (!source.authenticate) continue;

		const isAuthenticated = await source.authenticate(workspacePath);
		if (!isAuthenticated) {
			throw new Error(
				`Authentication failed for source '${source.sourceId}'. Please configure credentials and try again.`,
			);
		}
	}
}

async function runSourceLoop(sourceRun: SourceRun, config: Config, progress: ProgressReporter): Promise<never> {
	const { source, publishers } = sourceRun;
	const logger = createLogger(source.sourceId);
	const intervalMinutes = config.sources[source.sourceId].updateIntervalMinutes;
	const intervalMs = intervalMinutes * 60 * 1000;

	while (true) {
		logger.info(`Starting ${source.sourceId} fetch cycle for ${publishers.length} publisher(s).`);
		const errors = await runSource(source, publishers, progress);
		if (errors.length > 0) {
			logger.warn(`${source.sourceId} fetch cycle completed with ${errors.length} publisher error(s).`);
		} else {
			logger.info(`${source.sourceId} fetch cycle completed.`);
		}

		const nextFetchAt = new Date(Date.now() + intervalMs);
		emitPublisherWait(source.sourceId, publishers, nextFetchAt, progress);
		logger.info(`Waiting ${intervalMinutes} minute(s) before next ${source.sourceId} fetch cycle.`);
		await sleep(intervalMs);
	}
}

async function runSource(
	source: Source,
	publishers: PublisherTask[],
	progress: ProgressReporter,
): Promise<PublisherError[]> {
	const logger = createLogger(source.sourceId);
	const errors: PublisherError[] = [];

	for (const { publisherId, context } of publishers) {
		const attribution = { domain: context.domain, sourceId: source.sourceId, publisher: publisherId };
		try {
			progress.emit({ type: "publisher-fetch-start", ...attribution, startedAt: new Date() });
			await source.runOnce(context, publisherId);
			progress.emit({ type: "publisher-fetch-complete", ...attribution, finishedAt: new Date() });
		} catch (error) {
			const message = formatError(error);
			errors.push({ sourceId: source.sourceId, publisherId, error });
			progress.emit({ type: "publisher-fetch-error", ...attribution, finishedAt: new Date(), message });
			logger.error(`Error processing '${publisherId}': ${message}`);
		}
	}

	return errors;
}

function emitPublisherWait(
	sourceId: SourceId,
	publishers: PublisherTask[],
	nextFetchAt: Date,
	progress: ProgressReporter,
): void {
	for (const { publisherId, context } of publishers) {
		progress.emit({
			type: "publisher-wait",
			domain: context.domain,
			sourceId,
			publisher: publisherId,
			nextFetchAt,
		});
	}
}

function createConsoleLogReporter(debug: boolean): LogReporter {
	return {
		log(record): void {
			if (record.level === "debug" && !debug) return;
			console.log(formatLogRecord(record));
		},
	};
}

function isInteractiveTerminal(): boolean {
	return process.stdout.isTTY === true && process.stdin.isTTY === true;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isProviderFactory(value: unknown): value is ProviderFactory {
	return typeof value === "function";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveEnvVars(object: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(object).map(([key, value]) => {
			if (typeof value === "string" && value.startsWith("env.")) return [key, process.env[value.slice(4)]];
			if (isPlainObject(value)) return [key, resolveEnvVars(value)];
			return [key, value];
		}),
	);
}
