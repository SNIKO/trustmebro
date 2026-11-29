import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createLogger } from "../../utils/logger.js";
import type { DashboardSession } from "./session.js";

export interface DashboardHost {
	url: string;
	stop(): Promise<void>;
}

type DashboardAssets = {
	"/": { content: Buffer; contentType: string };
	"/dashboard.js": { content: Buffer; contentType: string };
	"/dashboard.css": { content: Buffer; contentType: string };
};

const log = createLogger("dashboard");
const HOST = "127.0.0.1";

export async function startDashboardHost(session: DashboardSession): Promise<DashboardHost> {
	const assets = await loadAssets();
	let isStopping = false;
	const server = createServer((request, response) => serveRequest(request, response, assets, session, isStopping));

	await listen(server);
	server.on("error", (error) => log.warn(`Dashboard host error: ${error.message}`));

	const address = server.address();
	if (!isAddressInfo(address)) {
		await closeServer(server);
		throw new Error("Dashboard host did not receive a TCP address.");
	}

	return {
		url: `http://${HOST}:${address.port}/`,
		async stop(): Promise<void> {
			if (isStopping) return;
			isStopping = true;
			await closeServer(server);
		},
	};
}

function serveRequest(
	request: IncomingMessage,
	response: ServerResponse,
	assets: DashboardAssets,
	session: DashboardSession,
	isStopping: boolean,
): void {
	response.setHeader("Cache-Control", "no-store");

	if (!isLoopback(request.socket.remoteAddress)) {
		sendText(response, 403, "Forbidden");
		return;
	}
	if (isStopping) {
		sendText(response, 503, "Dashboard unavailable");
		return;
	}

	const pathname = parsePathname(request.url);
	if (request.method !== "GET" || !pathname) {
		sendText(response, 404, "Not found");
		return;
	}
	if (pathname === "/api/dashboard") {
		sendJson(response, session);
		return;
	}

	const asset = getAsset(assets, pathname);
	if (!asset) {
		sendText(response, 404, "Not found");
		return;
	}

	response.writeHead(200, {
		"Content-Type": asset.contentType,
		"Content-Length": asset.content.byteLength,
	});
	response.end(asset.content);
}

async function loadAssets(): Promise<DashboardAssets> {
	const assetDirectory = await findAssetDirectory();
	const [html, script, stylesheet] = await Promise.all([
		readFile(path.join(assetDirectory, "index.html")),
		readFile(path.join(assetDirectory, "dashboard.js")),
		readFile(path.join(assetDirectory, "dashboard.css")),
	]);

	return {
		"/": { content: html, contentType: "text/html; charset=utf-8" },
		"/dashboard.js": { content: script, contentType: "text/javascript; charset=utf-8" },
		"/dashboard.css": { content: stylesheet, contentType: "text/css; charset=utf-8" },
	};
}

async function findAssetDirectory(): Promise<string> {
	const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
	const candidates = [moduleDirectory, path.join(moduleDirectory, "public")];

	for (const candidate of candidates) {
		try {
			await readFile(path.join(candidate, "index.html"));
			return candidate;
		} catch {}
	}

	throw new Error("Dashboard assets were not found.");
}

function listen(server: ReturnType<typeof createServer>): Promise<void> {
	return new Promise((resolve, reject) => {
		function rejectListen(error: Error): void {
			server.off("listening", resolveListen);
			reject(error);
		}

		function resolveListen(): void {
			server.off("error", rejectListen);
			resolve();
		}

		server.once("error", rejectListen);
		server.once("listening", resolveListen);
		server.listen(0, HOST);
	});
}

function closeServer(server: ReturnType<typeof createServer>): Promise<void> {
	return new Promise((resolve, reject) => {
		if (!server.listening) {
			resolve();
			return;
		}

		server.close((error) => {
			if (error) reject(error);
			else resolve();
		});
	});
}

function sendJson(response: ServerResponse, session: DashboardSession): void {
	const body = JSON.stringify(session.getSnapshot());
	response.writeHead(200, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": Buffer.byteLength(body),
	});
	response.end(body);
}

function sendText(response: ServerResponse, status: number, body: string): void {
	response.writeHead(status, {
		"Content-Type": "text/plain; charset=utf-8",
		"Content-Length": Buffer.byteLength(body),
	});
	response.end(body);
}

function getAsset(assets: DashboardAssets, pathname: string): DashboardAssets[keyof DashboardAssets] | undefined {
	if (pathname === "/") return assets["/"];
	if (pathname === "/dashboard.js") return assets["/dashboard.js"];
	if (pathname === "/dashboard.css") return assets["/dashboard.css"];
	return undefined;
}

function parsePathname(requestUrl: string | undefined): string | null {
	try {
		return new URL(requestUrl ?? "", `http://${HOST}`).pathname;
	} catch {
		return null;
	}
}

function isLoopback(remoteAddress: string | undefined): boolean {
	return remoteAddress === HOST || remoteAddress === "::1" || remoteAddress === `::ffff:${HOST}`;
}

function isAddressInfo(address: AddressInfo | string | null): address is AddressInfo {
	return typeof address === "object" && address !== null;
}
