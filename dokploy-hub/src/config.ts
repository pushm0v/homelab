import { readFileSync } from "node:fs";

export interface InstanceConfig {
	id: string;
	name: string;
	url: string;
	apiKey: string;
	/** Extra headers, e.g. Cloudflare Access service-token headers. */
	headers: Record<string, string>;
	/** Run `docker ps` on each host every poll. Disable on very busy hosts. */
	containers: boolean;
}

export interface HubConfig {
	port: number;
	pollIntervalSeconds: number;
	requestTimeoutMs: number;
	checkUpdates: boolean;
	alertWebhookUrl: string | null;
	auth: { username: string; password: string } | null;
	instances: InstanceConfig[];
}

// "env:NAME" pulls the value from the environment so secrets stay out of the file.
const resolveSecret = (value: unknown, field: string): string => {
	if (typeof value !== "string" || value === "") {
		throw new Error(`${field} is required`);
	}
	if (!value.startsWith("env:")) return value;
	const name = value.slice(4);
	const resolved = process.env[name];
	if (!resolved) throw new Error(`${field}: environment variable ${name} is not set`);
	return resolved;
};

const slug = (s: string) =>
	s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export const parseInstances = (raw: unknown): InstanceConfig[] => {
	if (!Array.isArray(raw) || raw.length === 0) {
		throw new Error("instances must be a non-empty array");
	}
	const seen = new Set<string>();
	return raw.map((item, i) => {
		const entry = item as Record<string, unknown>;
		const where = `instances[${i}]`;
		const url = String(entry.url ?? "").replace(/\/+$/, "");
		if (!/^https?:\/\//.test(url)) throw new Error(`${where}.url must start with http(s)://`);
		const name = String(entry.name ?? new URL(url).host);
		const id = slug(String(entry.id ?? name));
		if (seen.has(id)) throw new Error(`${where}: duplicate id "${id}"`);
		seen.add(id);
		const headers: Record<string, string> = {};
		for (const [k, v] of Object.entries((entry.headers as Record<string, unknown>) ?? {})) {
			headers[k] = resolveSecret(v, `${where}.headers.${k}`);
		}
		return {
			id,
			name,
			url,
			apiKey: resolveSecret(entry.apiKey, `${where}.apiKey`),
			headers,
			containers: entry.containers !== false,
		};
	});
};

export const loadConfig = (): HubConfig => {
	const path = process.env.CONFIG_PATH ?? "config/instances.json";
	let file: Record<string, unknown> = {};
	if (process.env.DOKPLOY_INSTANCES) {
		file = { instances: JSON.parse(process.env.DOKPLOY_INSTANCES) };
	} else {
		try {
			file = JSON.parse(readFileSync(path, "utf8"));
		} catch (error) {
			throw new Error(
				`Could not read ${path} (${(error as Error).message}). Copy config/instances.example.json or set DOKPLOY_INSTANCES.`,
			);
		}
	}

	const num = (env: string | undefined, fallback: unknown, def: number) => {
		const n = Number(env ?? fallback ?? def);
		return Number.isFinite(n) && n > 0 ? n : def;
	};

	const username = process.env.HUB_USERNAME;
	const password = process.env.HUB_PASSWORD;

	return {
		port: num(process.env.PORT, file.port, 3000),
		pollIntervalSeconds: Math.max(10, num(process.env.POLL_INTERVAL_SECONDS, file.pollIntervalSeconds, 30)),
		requestTimeoutMs: num(process.env.REQUEST_TIMEOUT_MS, file.requestTimeoutMs, 10_000),
		checkUpdates: (process.env.CHECK_UPDATES ?? String(file.checkUpdates ?? true)) !== "false",
		alertWebhookUrl: process.env.ALERT_WEBHOOK_URL ?? (file.alertWebhookUrl as string) ?? null,
		auth: username && password ? { username, password } : null,
		instances: parseInstances(file.instances),
	};
};
