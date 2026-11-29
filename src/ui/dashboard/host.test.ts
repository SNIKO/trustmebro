import { afterEach, describe, expect, test } from "bun:test";

import { createDashboardSession, type DashboardHost, startDashboardHost } from "./index.js";

const hosts: DashboardHost[] = [];

afterEach(async () => {
	await Promise.all(hosts.splice(0).map((host) => host.stop()));
});

describe("dashboard host", () => {
	test("serves browser assets and the snapshot on loopback", async () => {
		const session = createSession();
		await session.initialize();
		const host = await startDashboardHost(session);
		hosts.push(host);

		expect(new URL(host.url).hostname).toBe("127.0.0.1");

		const htmlResponse = await fetch(host.url);
		const html = await htmlResponse.text();
		expect(htmlResponse.status).toBe(200);
		expect(htmlResponse.headers.get("content-type")).toBe("text/html; charset=utf-8");
		expect(htmlResponse.headers.get("cache-control")).toBe("no-store");
		expect(htmlResponse.headers.get("access-control-allow-origin")).toBeNull();
		expect(html).toContain("Fetching");
		expect(html).toContain("Processing");

		const scriptResponse = await fetch(new URL("dashboard.js", host.url));
		const styleResponse = await fetch(new URL("dashboard.css", host.url));
		expect(scriptResponse.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
		expect(styleResponse.headers.get("content-type")).toBe("text/css; charset=utf-8");

		const apiResponse = await fetch(new URL("api/dashboard", host.url));
		const snapshot = await apiResponse.json();
		expect(apiResponse.status).toBe(200);
		expect(apiResponse.headers.get("content-type")).toBe("application/json; charset=utf-8");
		expect(snapshot).toMatchObject({ rows: [{ publisher: "investing" }] });
	});

	test("returns a newer snapshot after a progress observation", async () => {
		const session = createSession();
		await session.initialize();
		const host = await startDashboardHost(session);
		hosts.push(host);

		const firstResponse = await fetch(new URL("api/dashboard", host.url));
		const firstSnapshot = await firstResponse.text();
		session.progress.emit({
			type: "content-raw-added",
			domain: "markets",
			sourceId: "reddit",
			publisher: "investing",
			count: 1,
		});

		const secondResponse = await fetch(new URL("api/dashboard", host.url));
		const secondSnapshot = await secondResponse.text();
		expect(secondSnapshot).not.toBe(firstSnapshot);
		expect(secondSnapshot).toContain('"version":1');
		expect(secondSnapshot).toContain('"total":1');
	});

	test("returns plain 404 responses for unsupported routes and methods", async () => {
		const session = createSession();
		await session.initialize();
		const host = await startDashboardHost(session);
		hosts.push(host);

		const missingResponse = await fetch(new URL("missing", host.url));
		const postResponse = await fetch(new URL("api/dashboard", host.url), { method: "POST" });
		expect(missingResponse.status).toBe(404);
		expect(await missingResponse.text()).toBe("Not found");
		expect(postResponse.status).toBe(404);
		expect(postResponse.headers.get("cache-control")).toBe("no-store");
	});
});

function createSession() {
	return createDashboardSession({
		domains: [],
		publishers: [{ domain: "markets", sourceId: "reddit", publisher: "investing" }],
	});
}
