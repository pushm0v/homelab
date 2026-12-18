import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { type HubConfig, loadConfig } from "./config.ts";
import { Hub } from "./hub.ts";

const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));
const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".svg": "image/svg+xml",
};

const digest = (s: string) => createHash("sha256").update(s).digest();

const authorized = (req: IncomingMessage, auth: HubConfig["auth"]) => {
	if (!auth) return true;
	const header = req.headers.authorization ?? "";
	if (!header.startsWith("Basic ")) return false;
	const [user, ...rest] = Buffer.from(header.slice(6), "base64").toString().split(":");
	// Hash both sides so timingSafeEqual gets equal-length buffers.
	return (
		timingSafeEqual(digest(user ?? ""), digest(auth.username)) &&
		timingSafeEqual(digest(rest.join(":")), digest(auth.password))
	);
};

const send = (res: ServerResponse, status: number, body: unknown) => {
	res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
	res.end(JSON.stringify(body));
};

export const createApp = (config: HubConfig, hub: Hub) =>
	createServer(async (req, res) => {
		const url = new URL(req.url ?? "/", "http://localhost");

		if (url.pathname === "/healthz") return send(res, 200, { ok: true });

		if (!authorized(req, config.auth)) {
			res.writeHead(401, { "www-authenticate": 'Basic realm="dokploy-hub"' });
			return res.end("Unauthorized");
		}

		res.setHeader("x-content-type-options", "nosniff");
		res.setHeader("referrer-policy", "no-referrer");

		if (url.pathname === "/api/state" && req.method === "GET") return send(res, 200, hub.state());

		if (url.pathname === "/api/refresh" && req.method === "POST") {
			const id = url.searchParams.get("instance");
			await (id ? hub.pollOne(id) : hub.pollAll());
			return send(res, 200, hub.state());
		}

		if (req.method !== "GET") return send(res, 405, { error: "Method not allowed" });

		const file = normalize(join(PUBLIC_DIR, url.pathname === "/" ? "index.html" : url.pathname));
		if (!file.startsWith(PUBLIC_DIR)) return send(res, 404, { error: "Not found" });
		try {
			const body = await readFile(file);
			res.writeHead(200, {
				"content-type": MIME[extname(file)] ?? "application/octet-stream",
				"content-security-policy":
					"default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'",
			});
			res.end(body);
		} catch {
			send(res, 404, { error: "Not found" });
		}
	});

if (import.meta.main) {
	const config = loadConfig();
	const hub = new Hub(config);
	hub.start();
	const server = createApp(config, hub).listen(config.port, () => {
		console.log(
			`dokploy-hub on :${config.port} watching ${config.instances.length} instance(s) every ${config.pollIntervalSeconds}s${config.auth ? "" : " (no auth: set HUB_USERNAME/HUB_PASSWORD)"}`,
		);
	});
	for (const signal of ["SIGINT", "SIGTERM"] as const) {
		process.on(signal, () => {
			hub.stop();
			server.close(() => process.exit(0));
		});
	}
}
