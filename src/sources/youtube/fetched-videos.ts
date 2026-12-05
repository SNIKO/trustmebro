import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import YAML from "yaml";
import { z } from "zod";

type FetchedVideos = { startDate: Date; videoIds: Set<string> };

const videoSchema = z.object({
	id: z.string().optional(),
	created_at: z.union([z.string(), z.date()]).optional(),
});

export async function readFetchedVideos(
	contentDir: string,
	publisherId: string,
	startDate: Date,
): Promise<FetchedVideos> {
	const publisher = publisherId.replace(/^@/, "").toLowerCase();
	const directory = path.join(contentDir, "raw", "youtube", publisher);
	const files = await listMarkdown(directory);
	let latest = startDate.getTime();
	const videoIds = new Set<string>();
	for (const file of files) {
		const markdown = await readFile(file, "utf8");
		const video = extractVideoMetadata(markdown);
		if (video?.id) videoIds.add(video.id);
		const timestamp = new Date(video?.created_at ?? "").getTime();
		if (Number.isFinite(timestamp)) latest = Math.max(latest, timestamp);
	}
	return { startDate: new Date(latest), videoIds };
}

async function listMarkdown(directory: string): Promise<string[]> {
	try {
		const entries = await readdir(directory, { recursive: true, withFileTypes: true });
		const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".md"));
		return files.map((entry) => path.join(entry.parentPath, entry.name));
	} catch (error) {
		if (isMissingFile(error)) return [];
		throw error;
	}
}

function extractVideoMetadata(markdown: string): z.infer<typeof videoSchema> | null {
	const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown)?.[1];
	if (!frontMatter) return null;
	try {
		const video = videoSchema.safeParse(YAML.parse(frontMatter));
		return video.success ? video.data : null;
	} catch {
		return null;
	}
}

function isMissingFile(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}
