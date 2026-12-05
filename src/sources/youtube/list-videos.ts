import { z } from "zod";

import type { FlatPlaylistEntry } from "./types.js";

const channelResponseSchema = z.object({
	items: z
		.array(
			z.object({
				id: z.string(),
			}),
		)
		.default([]),
});

const searchResponseSchema = z.object({
	nextPageToken: z.string().optional(),
	items: z.array(
		z.object({
			id: z.object({ videoId: z.string() }),
			snippet: z.object({ title: z.string(), publishedAt: z.iso.datetime() }),
		}),
	),
});

const errorResponseSchema = z.object({
	error: z.object({ message: z.string() }),
});

type SearchVideo = z.infer<typeof searchResponseSchema>["items"][number];

export async function listVideos(channelId: string, startDate?: Date): Promise<FlatPlaylistEntry[]> {
	const apiKey = process.env.YOUTUBE_API_KEY?.trim();
	if (!apiKey) throw new Error("Set YOUTUBE_API_KEY to list YouTube uploads (enable YouTube Data API v3).");
	const channelFilter = resolveChannelFilter(channelId);
	const channelResponse = await requestYouTube("channels", { part: "id", ...channelFilter }, apiKey);
	const channels = channelResponseSchema.parse(channelResponse);
	const resolvedId = channels.items[0]?.id;
	if (!resolvedId) throw new Error(`YouTube channel not found: ${channelId}`);
	const videos = await searchVideos(resolvedId, apiKey, startDate);
	if (!startDate) return videos;
	return videos.filter((video) => video.timestamp === undefined || video.timestamp * 1000 >= startDate.getTime());
}

async function searchVideos(channelId: string, apiKey: string, startDate?: Date): Promise<FlatPlaylistEntry[]> {
	let pageToken = "";
	const videos = new Map<string, FlatPlaylistEntry>();
	do {
		const parameters = buildSearchParameters(channelId, pageToken, startDate);
		const response = await requestYouTube("search", parameters, apiKey);
		const page = searchResponseSchema.parse(response);
		for (const video of page.items) {
			videos.set(video.id.videoId, buildVideoEntry(video));
		}
		pageToken = page.nextPageToken ?? "";
	} while (pageToken);
	return [...videos.values()].sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
}

function buildSearchParameters(channelId: string, pageToken: string, startDate?: Date): Record<string, string> {
	const parameters: Record<string, string> = {
		part: "snippet",
		type: "video",
		order: "date",
		safeSearch: "none",
		maxResults: "50",
		channelId,
		pageToken,
	};
	// Include uploads at the checkpoint even if publishedAfter is exclusive.
	if (startDate) parameters.publishedAfter = new Date(startDate.getTime() - 1000).toISOString();
	return parameters;
}

function buildVideoEntry(video: SearchVideo): FlatPlaylistEntry {
	const { videoId } = video.id;
	return {
		id: videoId,
		title: video.snippet.title,
		url: `https://www.youtube.com/watch?v=${videoId}`,
		timestamp: Date.parse(video.snippet.publishedAt) / 1000,
	};
}

async function requestYouTube(resource: string, parameters: Record<string, string>, apiKey: string): Promise<unknown> {
	const url = new URL(`https://www.googleapis.com/youtube/v3/${resource}`);
	url.search = new URLSearchParams(parameters).toString();
	const response = await fetch(url, {
		headers: { "X-Goog-Api-Key": apiKey },
		signal: AbortSignal.timeout(30_000),
	});
	const payload: unknown = await response.json();
	if (response.ok) return payload;
	const failure = errorResponseSchema.safeParse(payload);
	const message = failure.success ? failure.data.error.message.replaceAll(apiKey, "[REDACTED]") : response.statusText;
	throw new Error(`YouTube API ${resource} failed (HTTP ${response.status}): ${message}`);
}

function resolveChannelFilter(channelId: string): Record<string, string> {
	let identifier = channelId.trim();
	if (identifier.startsWith("https://") || identifier.startsWith("http://")) {
		const url = new URL(identifier);
		const segments = url.pathname.split("/").filter(Boolean);
		if (segments[0] === "channel" && segments[1]) return { id: segments[1] };
		if (segments[0] === "user" && segments[1]) return { forUsername: segments[1] };
		if (!segments[0]?.startsWith("@")) throw new Error(`Use a YouTube @handle or channel ID: ${channelId}`);
		identifier = segments[0];
	}
	if (identifier.startsWith("UC")) return { id: identifier };
	return { forHandle: identifier };
}
