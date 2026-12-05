import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { listVideos } from "./list-videos.js";

const originalApiKey = process.env.YOUTUBE_API_KEY;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
const channelResponse = { items: [{ id: "UCexample" }] };

beforeEach(() => {
	process.env.YOUTUBE_API_KEY = "test-youtube-key";
	fetchSpy = spyOn(globalThis, "fetch");
});

afterEach(() => {
	fetchSpy.mockRestore();
	if (originalApiKey === undefined) delete process.env.YOUTUBE_API_KEY;
	else process.env.YOUTUBE_API_KEY = originalApiKey;
});

describe("YouTube API video discovery", () => {
	test("returns videos oldest first across result pages", async () => {
		fetchSpy.mockResolvedValueOnce(Response.json(channelResponse));
		fetchSpy.mockResolvedValueOnce(
			Response.json({
				nextPageToken: "older-page",
				items: [video("newest", "2026-03-01T00:00:00Z"), video("middle", "2026-02-01T00:00:00Z")],
			}),
		);
		fetchSpy.mockResolvedValueOnce(Response.json({ items: [video("oldest", "2026-01-01T00:00:00Z")] }));

		const videos = await listVideos("example", new Date("2026-01-01T00:00:00Z"));
		expect(videos.map((entry) => entry.id)).toEqual(["oldest", "middle", "newest"]);
	});

	test("paginates date-filtered search and deduplicates videos across pages", async () => {
		fetchSpy.mockResolvedValueOnce(Response.json(channelResponse));
		fetchSpy.mockResolvedValueOnce(
			Response.json({
				nextPageToken: "second-page",
				items: [video("regular"), video("stream")],
			}),
		);
		fetchSpy.mockResolvedValueOnce(Response.json({ items: [video("stream"), video("short")] }));
		const startDate = new Date("2026-01-01T00:00:00Z");
		const videos = await listVideos("@SATOSHIFRIENDS", startDate);
		expect(videos.map((entry) => entry.id)).toEqual(["regular", "stream", "short"]);
		expect(videos[0]).toEqual({
			id: "regular",
			title: "Video regular",
			url: "https://www.youtube.com/watch?v=regular",
			timestamp: Date.parse("2026-01-02T03:04:05Z") / 1000,
		});
		const lookup = new URL(String(fetchSpy.mock.calls[0]?.[0]));
		expect(lookup.searchParams.get("forHandle")).toBe("@SATOSHIFRIENDS");
		expect(lookup.toString()).not.toContain("test-youtube-key");
		expect(fetchSpy.mock.calls[0]?.[1]?.headers).toEqual({ "X-Goog-Api-Key": "test-youtube-key" });
		for (const call of fetchSpy.mock.calls.slice(1)) {
			const url = new URL(String(call[0]));
			expect(url.pathname).toBe("/youtube/v3/search");
			expect(url.searchParams.get("channelId")).toBe("UCexample");
			expect(url.searchParams.get("type")).toBe("video");
			expect(url.searchParams.get("order")).toBe("date");
			expect(url.searchParams.get("maxResults")).toBe("50");
			expect(url.searchParams.get("publishedAfter")).toBe("2025-12-31T23:59:59.000Z");
		}
		expect(new URL(String(fetchSpy.mock.calls[2]?.[0])).searchParams.get("pageToken")).toBe("second-page");
	});

	test.each([
		["satoshifriends", "forHandle", "satoshifriends"],
		["UCcaseSensitive", "id", "UCcaseSensitive"],
		["https://www.youtube.com/@SATOSHIFRIENDS/videos", "forHandle", "@SATOSHIFRIENDS"],
		["https://www.youtube.com/channel/UCcaseSensitive", "id", "UCcaseSensitive"],
		["https://www.youtube.com/user/LegacyName", "forUsername", "LegacyName"],
	])("resolves %s", async (publisher, filter, identifier) => {
		fetchSpy.mockResolvedValueOnce(Response.json(channelResponse));
		fetchSpy.mockResolvedValueOnce(Response.json({ items: [] }));
		expect(await listVideos(publisher)).toEqual([]);
		expect(new URL(String(fetchSpy.mock.calls[0]?.[0])).searchParams.get(filter)).toBe(identifier);
	});

	test("requires an API key before making requests", async () => {
		delete process.env.YOUTUBE_API_KEY;
		await expect(listVideos("example")).rejects.toThrow("Set YOUTUBE_API_KEY");
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	test("keeps the checkpoint boundary and filters the one-second overlap", async () => {
		const boundary = "2026-06-01T00:00:00Z";
		fetchSpy.mockResolvedValueOnce(Response.json(channelResponse));
		fetchSpy.mockResolvedValueOnce(
			Response.json({
				items: [
					video("before", "2026-05-31T23:59:59Z"),
					video("equal", boundary),
					video("after", "2026-06-02T00:00:00Z"),
				],
			}),
		);
		const videos = await listVideos("example", new Date(boundary));
		expect(videos.map((entry) => entry.id)).toEqual(["equal", "after"]);
	});

	test("reports channel lookup failures", async () => {
		fetchSpy.mockResolvedValueOnce(Response.json({ items: [] }));
		await expect(listVideos("missing")).rejects.toThrow("YouTube channel not found: missing");
	});

	test("reports quota errors without exposing the key or returning partial search results", async () => {
		fetchSpy.mockResolvedValueOnce(Response.json(channelResponse));
		fetchSpy.mockResolvedValueOnce(Response.json({ nextPageToken: "next", items: [video("first")] }));
		fetchSpy.mockResolvedValueOnce(
			Response.json(
				{
					error: { message: "Quota exceeded: test-youtube-key" },
				},
				{ status: 403 },
			),
		);
		await expect(listVideos("example")).rejects.toThrow(
			"YouTube API search failed (HTTP 403): Quota exceeded: [REDACTED]",
		);
	});
});

function video(videoId: string, publishedAt = "2026-01-02T03:04:05Z") {
	return { id: { videoId }, snippet: { title: `Video ${videoId}`, publishedAt } };
}
