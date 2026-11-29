import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import YAML from "yaml";

import type { SourceId } from "../../config.js";
import { createLogger } from "../../utils/logger.js";
import type { ProgressEvent, ProgressReporter } from "../events.js";

export type DashboardError = {
	id: number;
	category: "fetching" | "processing";
	occurredAt: string;
	domain: string;
	source: SourceId;
	publisher: string;
	message: string;
};

export type DashboardRow = {
	domain: string;
	source: SourceId;
	publisher: string;
	fetch: {
		status: "not-started" | "fetching" | "waiting" | "failed";
		lastFetchAt: string | null;
		nextFetchAt: string | null;
	};
	processing: {
		firstContentDate: string | null;
		lastContentDate: string | null;
		total: number;
		processed: number;
		remaining: number;
		active: number;
		status: "idle" | "pending" | "processing" | "retrying" | "failed";
	};
};

export type DashboardSnapshot = {
	version: number;
	generatedAt: string;
	rows: DashboardRow[];
	errors: DashboardError[];
};

export interface DashboardSession {
	initialize(): Promise<void>;
	progress: ProgressReporter;
	getSnapshot(): DashboardSnapshot;
}

export type DashboardSessionOptions = {
	domains: Array<{ name: string; contentDir: string }>;
	publishers: Array<{ domain: string; sourceId: SourceId; publisher: string }>;
};

type ContentInventory = {
	firstContentDate: string | null;
	lastContentDate: string | null;
	total: number;
	processed: number;
};

const log = createLogger("dashboard");
const MAX_ERRORS = 100;

export function createDashboardSession(options: DashboardSessionOptions): DashboardSession {
	const contentDirectories = new Map(options.domains.map(({ name, contentDir }) => [name, contentDir]));
	const rows = new Map<string, DashboardRow>();
	const errors: DashboardError[] = [];
	let initialized = false;
	let nextErrorId = 1;
	let version = 0;

	for (const publisher of options.publishers) {
		rows.set(buildRowKey(publisher.domain, publisher.sourceId, publisher.publisher), createRow(publisher));
	}

	function emit(event: ProgressEvent): void {
		const key = buildRowKey(event.domain, event.sourceId, event.publisher);
		const row = rows.get(key);
		if (!row) return;

		const previousRow = JSON.stringify(row);
		const previousErrorId = nextErrorId;
		applyEvent(row, event, appendError);
		if (previousRow !== JSON.stringify(row) || previousErrorId !== nextErrorId) version++;
	}

	function appendError(error: Omit<DashboardError, "id">): void {
		errors.unshift({ id: nextErrorId++, ...error });
		if (errors.length > MAX_ERRORS) errors.length = MAX_ERRORS;
	}

	return {
		progress: { emit },
		async initialize(): Promise<void> {
			if (initialized) return;
			initialized = true;

			await Promise.all(
				[...rows.values()].map(async (row) => {
					const contentDir = contentDirectories.get(row.domain);
					if (!contentDir) return;

					const inventory = await inventoryPublisher(contentDir, row);
					applyInventory(row, inventory);
				}),
			);
		},
		getSnapshot(): DashboardSnapshot {
			const snapshotRows = [...rows.values()].sort(compareRows).map(cloneRow);
			return {
				version,
				generatedAt: new Date().toISOString(),
				rows: snapshotRows,
				errors: errors.map((error) => ({ ...error })),
			};
		},
	};
}

function applyEvent(
	row: DashboardRow,
	event: ProgressEvent,
	appendError: (error: Omit<DashboardError, "id">) => void,
): void {
	switch (event.type) {
		case "publisher-register":
			return;
		case "publisher-fetch-start":
			row.fetch.status = "fetching";
			return;
		case "publisher-fetch-complete":
			row.fetch.status = "waiting";
			row.fetch.lastFetchAt = event.finishedAt.toISOString();
			return;
		case "publisher-fetch-error":
			row.fetch.status = "failed";
			row.fetch.lastFetchAt = event.finishedAt.toISOString();
			appendError(buildError("fetching", event.finishedAt, event));
			return;
		case "publisher-wait":
			row.fetch.nextFetchAt = event.nextFetchAt.toISOString();
			if (row.fetch.status !== "failed") row.fetch.status = "waiting";
			return;
		case "content-raw-added":
			row.processing.total += Math.max(event.count, 0);
			refreshProcessingTotals(row);
			return;
		case "content-processed-removed":
			row.processing.processed = Math.max(row.processing.processed - Math.max(event.count, 0), 0);
			refreshProcessingTotals(row);
			return;
		case "content-index-start":
			row.processing.active++;
			row.processing.status = "processing";
			return;
		case "content-index-complete":
			row.processing.processed = Math.min(row.processing.processed + 1, row.processing.total);
			row.processing.active = decrement(row.processing.active);
			finishProcessing(row);
			return;
		case "content-index-error":
			row.processing.active = decrement(row.processing.active);
			row.processing.status = "failed";
			appendError(buildError("processing", new Date(), event));
			return;
		case "content-index-retry":
			row.processing.active = decrement(row.processing.active);
			row.processing.status = "retrying";
	}
}

function buildError(
	category: DashboardError["category"],
	occurredAt: Date,
	event: { domain: string; sourceId: SourceId; publisher: string; message: string },
): Omit<DashboardError, "id"> {
	return {
		category,
		occurredAt: occurredAt.toISOString(),
		domain: event.domain,
		source: event.sourceId,
		publisher: event.publisher,
		message: event.message,
	};
}

function applyInventory(row: DashboardRow, inventory: ContentInventory): void {
	row.processing.firstContentDate = inventory.firstContentDate;
	row.processing.lastContentDate = inventory.lastContentDate;
	row.processing.total = inventory.total;
	row.processing.processed = inventory.processed;
	row.processing.remaining = Math.max(inventory.total - inventory.processed, 0);
	row.processing.status = row.processing.remaining > 0 ? "pending" : "idle";
}

async function inventoryPublisher(contentDir: string, row: DashboardRow): Promise<ContentInventory> {
	const publisherPath = path.join(row.source, row.publisher);
	const rawDir = path.join(contentDir, "raw", publisherPath);
	const processedDir = path.join(contentDir, "processed", publisherPath);
	const rawPaths = await listMarkdown(rawDir);
	const processedPaths = new Set(await listMarkdown(processedDir));
	const contentDates = await readContentDates(rawDir, rawPaths);

	return {
		firstContentDate: contentDates[0] ?? null,
		lastContentDate: contentDates.at(-1) ?? null,
		total: rawPaths.length,
		processed: rawPaths.filter((relativePath) => processedPaths.has(relativePath)).length,
	};
}

async function listMarkdown(directory: string): Promise<string[]> {
	try {
		const entries = await readdir(directory, { recursive: true, withFileTypes: true });
		return entries
			.filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
			.map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)));
	} catch (error) {
		if (getErrorCode(error) !== "ENOENT") log.warn(`Could not inventory '${directory}': ${formatError(error)}`);
		return [];
	}
}

async function readContentDates(rawDir: string, relativePaths: string[]): Promise<string[]> {
	const dates: string[] = [];

	for (const relativePath of relativePaths) {
		const filePath = path.join(rawDir, relativePath);
		try {
			const markdown = await readFile(filePath, "utf8");
			const contentDate = extractContentDate(markdown);
			if (contentDate) dates.push(contentDate);
			else log.warn(`Skipping invalid created_at in '${filePath}'.`);
		} catch (error) {
			log.warn(`Could not read '${filePath}': ${formatError(error)}`);
		}
	}

	return dates.sort();
}

function extractContentDate(markdown: string): string | null {
	const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown)?.[1];
	if (!frontMatter) return null;

	try {
		const parsed: unknown = YAML.parse(frontMatter);
		if (!isRecord(parsed)) return null;

		const createdAt = parsed.created_at;
		if (typeof createdAt !== "string" && !(createdAt instanceof Date)) return null;

		const date = new Date(createdAt);
		if (Number.isNaN(date.getTime())) return null;
		return date.toISOString().slice(0, 10);
	} catch {
		return null;
	}
}

function refreshProcessingTotals(row: DashboardRow): void {
	row.processing.processed = Math.min(row.processing.processed, row.processing.total);
	row.processing.remaining = Math.max(row.processing.total - row.processing.processed, 0);
	if (row.processing.status === "idle" || row.processing.status === "pending") {
		row.processing.status = row.processing.remaining > 0 ? "pending" : "idle";
	}
}

function finishProcessing(row: DashboardRow): void {
	row.processing.remaining = Math.max(row.processing.total - row.processing.processed, 0);
	row.processing.status = row.processing.remaining > 0 ? "pending" : "idle";
}

function createRow(publisher: DashboardSessionOptions["publishers"][number]): DashboardRow {
	return {
		domain: publisher.domain,
		source: publisher.sourceId,
		publisher: publisher.publisher,
		fetch: { status: "not-started", lastFetchAt: null, nextFetchAt: null },
		processing: {
			firstContentDate: null,
			lastContentDate: null,
			total: 0,
			processed: 0,
			remaining: 0,
			active: 0,
			status: "idle",
		},
	};
}

function cloneRow(row: DashboardRow): DashboardRow {
	return { ...row, fetch: { ...row.fetch }, processing: { ...row.processing } };
}

function compareRows(left: DashboardRow, right: DashboardRow): number {
	return (
		left.domain.localeCompare(right.domain) ||
		left.source.localeCompare(right.source) ||
		left.publisher.localeCompare(right.publisher)
	);
}

function buildRowKey(domain: string, source: SourceId, publisher: string): string {
	return `${domain}\u0000${source}\u0000${publisher}`;
}

function decrement(value: number): number {
	return Math.max(value - 1, 0);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getErrorCode(error: unknown): string | undefined {
	return isRecord(error) && typeof error.code === "string" ? error.code : undefined;
}

function formatError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
