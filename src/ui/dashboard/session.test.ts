import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createDashboardSession } from "./index.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
	await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("dashboard session inventory", () => {
	test("creates sorted publisher rows and counts corresponding markdown", async () => {
		const contentDir = await createTemporaryDirectory();
		await writeMarkdown(contentDir, "raw/youtube/alpha/2026-01/first.md", "2026-01-15T08:30:00-05:00");
		await writeMarkdown(contentDir, "raw/youtube/alpha/2026-07/last.md", "2026-07-27T23:30:00-02:00");
		await writeMarkdown(contentDir, "processed/youtube/alpha/2026-01/first.md", "2026-01-15T13:30:00Z");
		await writeMarkdown(contentDir, "processed/youtube/alpha/stale.md", "2026-01-15T13:30:00Z");

		const session = createDashboardSession({
			domains: [{ name: "markets", contentDir }],
			publishers: [
				{ domain: "markets", sourceId: "youtube", publisher: "empty" },
				{ domain: "markets", sourceId: "youtube", publisher: "alpha" },
			],
		});
		await session.initialize();

		const snapshot = session.getSnapshot();
		expect(snapshot.version).toBe(0);
		expect(snapshot.rows.map((row) => row.publisher)).toEqual(["alpha", "empty"]);
		expect(snapshot.rows[0]?.processing).toEqual({
			firstContentDate: "2026-01-15",
			lastContentDate: "2026-07-28",
			total: 2,
			processed: 1,
			remaining: 1,
			active: 0,
			status: "pending",
		});
		expect(snapshot.rows[1]?.processing.total).toBe(0);
		expect(snapshot.rows[1]?.processing.status).toBe("idle");
	});
});

describe("dashboard session observations", () => {
	test("projects fetch lifecycle and preserves failed scheduling", async () => {
		const session = createSession();
		await session.initialize();
		const progress = session.progress;
		const firstWait = new Date("2026-07-28T13:00:00.000Z");
		const failure = new Date("2026-07-28T12:00:00.000Z");

		progress.emit({
			type: "publisher-fetch-start",
			domain: "markets",
			sourceId: "reddit",
			publisher: "investing",
			startedAt: new Date("2026-07-28T11:59:00.000Z"),
		});
		progress.emit({
			type: "publisher-fetch-error",
			domain: "markets",
			sourceId: "reddit",
			publisher: "investing",
			finishedAt: failure,
			message: "OAuth request failed",
		});
		progress.emit({
			type: "publisher-wait",
			domain: "markets",
			sourceId: "reddit",
			publisher: "investing",
			nextFetchAt: firstWait,
		});

		let snapshot = session.getSnapshot();
		expect(snapshot.version).toBe(3);
		expect(snapshot.rows[0]?.fetch).toEqual({
			status: "failed",
			lastFetchAt: failure.toISOString(),
			nextFetchAt: firstWait.toISOString(),
		});
		expect(snapshot.errors[0]).toMatchObject({
			category: "fetching",
			domain: "markets",
			source: "reddit",
			publisher: "investing",
			message: "OAuth request failed",
		});

		const success = new Date("2026-07-28T13:02:00.000Z");
		const secondWait = new Date("2026-07-28T14:02:00.000Z");
		progress.emit({
			type: "publisher-fetch-start",
			domain: "markets",
			sourceId: "reddit",
			publisher: "investing",
			startedAt: new Date("2026-07-28T13:01:00.000Z"),
		});
		progress.emit({
			type: "publisher-fetch-complete",
			domain: "markets",
			sourceId: "reddit",
			publisher: "investing",
			finishedAt: success,
		});
		progress.emit({
			type: "publisher-wait",
			domain: "markets",
			sourceId: "reddit",
			publisher: "investing",
			nextFetchAt: secondWait,
		});

		snapshot = session.getSnapshot();
		expect(snapshot.rows[0]?.fetch).toEqual({
			status: "waiting",
			lastFetchAt: success.toISOString(),
			nextFetchAt: secondWait.toISOString(),
		});
		expect(snapshot.errors).toHaveLength(1);
	});

	test("tracks processing totals, activity, retries, and errors", async () => {
		const session = createSession();
		await session.initialize();
		const attribution = { domain: "markets", sourceId: "reddit" as const, publisher: "investing" };

		session.progress.emit({ type: "content-raw-added", ...attribution, count: 2 });
		session.progress.emit({ type: "content-index-start", ...attribution });
		session.progress.emit({ type: "content-index-retry", ...attribution });
		session.progress.emit({ type: "content-index-start", ...attribution });
		session.progress.emit({ type: "content-index-error", ...attribution, message: "Model unavailable" });

		let snapshot = session.getSnapshot();
		expect(snapshot.rows[0]?.processing).toMatchObject({
			total: 2,
			processed: 0,
			remaining: 2,
			active: 0,
			status: "failed",
		});
		expect(snapshot.errors[0]).toMatchObject({ category: "processing", message: "Model unavailable" });

		session.progress.emit({ type: "content-index-start", ...attribution });
		session.progress.emit({ type: "content-index-complete", ...attribution });
		session.progress.emit({ type: "content-index-start", ...attribution });
		session.progress.emit({ type: "content-index-complete", ...attribution });
		snapshot = session.getSnapshot();
		expect(snapshot.rows[0]?.processing).toMatchObject({
			processed: 2,
			remaining: 0,
			active: 0,
			status: "idle",
		});
	});

	test("keeps only the newest 100 errors", async () => {
		const session = createSession();
		await session.initialize();

		for (let index = 0; index < 105; index++) {
			session.progress.emit({
				type: "content-index-error",
				domain: "markets",
				sourceId: "reddit",
				publisher: "investing",
				message: `failure-${index}`,
			});
		}

		const snapshot = session.getSnapshot();
		const errors = snapshot.errors;
		expect(snapshot.version).toBe(105);
		expect(errors).toHaveLength(100);
		expect(errors[0]?.message).toBe("failure-104");
		expect(errors.at(-1)?.message).toBe("failure-5");
	});
});

function createSession() {
	return createDashboardSession({
		domains: [],
		publishers: [{ domain: "markets", sourceId: "reddit", publisher: "investing" }],
	});
}

async function createTemporaryDirectory(): Promise<string> {
	const directory = await mkdtemp(path.join(os.tmpdir(), "trustmebro-dashboard-"));
	temporaryDirectories.push(directory);
	return directory;
}

async function writeMarkdown(contentDir: string, relativePath: string, createdAt: string): Promise<void> {
	const filePath = path.join(contentDir, relativePath);
	await mkdir(path.dirname(filePath), { recursive: true });
	await writeFile(filePath, `---\ncreated_at: ${createdAt}\n---\n\nContent\n`, "utf8");
}
