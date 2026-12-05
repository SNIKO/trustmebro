import path from "node:path";

import { createLogger } from "../../utils/logger.js";
import type { Source, SourceContext } from "../types.js";
import { hasYtDlp } from "./fetch.js";
import { readFetchedVideos } from "./fetched-videos.js";
import { listVideos } from "./list-videos.js";
import { processVideo } from "./process.js";
import { YouTubeSkippedState } from "./state.js";
import type { FlatPlaylistEntry } from "./types.js";

const log = createLogger("youtube");

export function createYoutubeSource(): Source | null {
	if (!hasYtDlp()) {
		return null;
	}

	return {
		sourceId: "youtube",

		async runOnce(context: SourceContext, publisherId: string): Promise<void> {
			await runYoutubeIndex(context, publisherId);
		},
	};
}

async function runYoutubeIndex(context: SourceContext, publisherId: string): Promise<void> {
	const state = new YouTubeSkippedState(context.workspacePath);
	await state.load();
	const newVideos = await findNewVideos(context, publisherId, state);
	const counts = await processNewVideos(context, publisherId, state, newVideos);
	log.info(
		`Completed @${publisherId} (${counts.processed} items${counts.errors > 0 ? `, ${counts.errors} errors` : ""})`,
	);
}

async function findNewVideos(
	context: SourceContext,
	publisherId: string,
	state: YouTubeSkippedState,
): Promise<FlatPlaylistEntry[]> {
	const contentDir = path.resolve(context.workspacePath, context.domainConfig.contentDir);
	const { startDate, videoIds } = await readFetchedVideos(contentDir, publisherId, context.domainConfig.startDate);
	log.info(`Fetching @${publisherId} videos since ${startDate.toISOString()}`);
	const videos = await listVideos(publisherId, startDate);
	const newVideos = videos.filter(
		(video) => video.id && !videoIds.has(video.id) && !state.isSkipped(publisherId, video.id),
	);
	log.info(`Found ${videos.length} videos since checkpoint for @${publisherId} (${newVideos.length} new)`);
	return newVideos;
}

async function processNewVideos(
	context: SourceContext,
	publisherId: string,
	state: YouTubeSkippedState,
	newVideos: Awaited<ReturnType<typeof listVideos>>,
): Promise<{ processed: number; errors: number }> {
	let processed = 0;
	let errors = 0;

	for (const entry of newVideos) {
		if (!entry.id) continue;

		const result = await processVideo({ context, publisherId, entry, state });
		if (result.status === "indexed") processed++;
		if (result.status === "error") {
			errors += logVideoError(publisherId, entry.title ?? entry.id, result.reason ?? "unknown error");
			break;
		}
	}

	return { processed, errors };
}

function logVideoError(publisherId: string, title: string, reason: string): number {
	log.error(`Failed to index video "${title}" for @${publisherId}: ${reason}`);
	return 1;
}
