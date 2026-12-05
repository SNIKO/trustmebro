import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readFetchedVideos } from "./fetched-videos.js";
import { YouTubeSkippedState } from "./state.js";

let workspace: string;
const configuredStartDate = new Date("2025-01-01T00:00:00Z");

beforeEach(async () => {
	workspace = await mkdtemp(path.join(os.tmpdir(), "trustmebro-youtube-sync-"));
});

afterEach(async () => {
	await rm(workspace, { recursive: true, force: true });
});

describe("YouTube incremental discovery state", () => {
	test("uses the configured date for channels with no fetched content", async () => {
		expect(await readFetchedVideos(workspace, "empty", configuredStartDate)).toEqual({
			startDate: configuredStartDate,
			videoIds: new Set(),
		});
	});

	test("gets saved IDs and the latest date from Markdown, ignoring the legacy index", async () => {
		const statePath = path.join(workspace, ".trustmebro", "index-youtube.yaml");
		await mkdir(path.dirname(statePath), { recursive: true });
		const legacyState = "example:\n  - deleted-video\n";
		await writeFile(statePath, legacyState);
		await writeVideo("example/2026-06/older.md", "2026-06-01T00:00:00Z");
		await writeVideo("example/2026-07/newest.md", "2026-07-15T12:34:56Z");
		await writeVideo("other/2026-12/unrelated.md", "2026-12-01T00:00:00Z");
		expect(await readFetchedVideos(workspace, "@EXAMPLE", configuredStartDate)).toEqual({
			startDate: new Date("2026-07-15T12:34:56Z"),
			videoIds: new Set(["older", "newest"]),
		});
		expect(await readFile(statePath, "utf8")).toBe(legacyState);
	});

	test("ignores malformed frontmatter, invalid dates, and file modification order", async () => {
		await writeVideo("example/newest.md", "2026-07-15T12:34:56Z");
		await writeVideo("example/older-written-last.md", "2026-01-01T00:00:00Z");
		await writeVideo("example/bad-date.md", "not-a-date");
		await writeFile(path.join(workspace, "raw/youtube/example/bad-yaml.md"), "---\ncreated_at: [\n---\n");
		await writeFile(path.join(workspace, "raw/youtube/example/missing-header.md"), "Some transcript");
		expect((await readFetchedVideos(workspace, "example", configuredStartDate)).startDate).toEqual(
			new Date("2026-07-15T12:34:56Z"),
		);
	});

	test("never fetches earlier than the configured start date", async () => {
		await writeVideo("example/older.md", "2024-01-01T00:00:00Z");
		expect((await readFetchedVideos(workspace, "example", configuredStartDate)).startDate).toEqual(configuredStartDate);
	});

	test("does not treat a deleted Markdown file as fetched", async () => {
		await writeVideo("example/newest.md", "2026-07-15T12:34:56Z");
		await writeVideo("example/older.md", "2026-06-01T00:00:00Z");
		await rm(path.join(workspace, "raw/youtube/example/newest.md"));
		expect(await readFetchedVideos(workspace, "example", configuredStartDate)).toEqual({
			startDate: new Date("2026-06-01T00:00:00Z"),
			videoIds: new Set(["older"]),
		});
	});

	test("persists members-only skips without creating a fetched-video index", async () => {
		const state = new YouTubeSkippedState(workspace);
		await state.load();
		await state.markSkipped("Example", "members-video", "members only");
		const reloaded = new YouTubeSkippedState(workspace);
		await reloaded.load();
		expect(reloaded.isSkipped("EXAMPLE", "members-video")).toBe(true);
		expect(await readdir(path.join(workspace, ".trustmebro"))).toEqual(["skipped-youtube.yaml"]);
	});
});

async function writeVideo(relativePath: string, publishedAt: string): Promise<void> {
	const filePath = path.join(workspace, "raw/youtube", relativePath);
	await mkdir(path.dirname(filePath), { recursive: true });
	const id = path.basename(relativePath, ".md");
	await writeFile(filePath, `---\r\nid: ${id}\r\ncreated_at: ${publishedAt}\r\n---\r\n\r\nTranscript`);
}
