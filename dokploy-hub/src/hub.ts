import { collectInstance, type InstanceSnapshot } from "./collector.ts";
import type { HubConfig } from "./config.ts";

const HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000;
const UPDATE_CHECK_MS = 60 * 60 * 1000;

interface HistoryPoint {
	at: number;
	state: InstanceSnapshot["state"];
	latencyMs: number | null;
}

export interface HubState {
	generatedAt: number;
	pollIntervalSeconds: number;
	latestRelease: string | null;
	instances: (InstanceSnapshot & { history: HistoryPoint[]; uptimePct: number | null })[];
}

export class Hub {
	private config: HubConfig;
	private snapshots = new Map<string, InstanceSnapshot>();
	private history = new Map<string, HistoryPoint[]>();
	private latestRelease: string | null = null;
	private lastUpdateCheck = 0;
	private timer: NodeJS.Timeout | null = null;
	private inFlight = new Set<string>();

	constructor(config: HubConfig) {
		this.config = config;
	}

	start() {
		void this.pollAll();
		this.timer = setInterval(() => void this.pollAll(), this.config.pollIntervalSeconds * 1000);
	}

	stop() {
		if (this.timer) clearInterval(this.timer);
	}

	async pollAll() {
		await Promise.all([
			...this.config.instances.map((instance) => this.pollOne(instance.id)),
			this.checkLatestRelease(),
		]);
	}

	async pollOne(id: string) {
		const instance = this.config.instances.find((i) => i.id === id);
		// A slow instance must not pile up overlapping polls.
		if (!instance || this.inFlight.has(id)) return;
		this.inFlight.add(id);
		try {
			const snap = await collectInstance(instance, this.config.requestTimeoutMs);
			const previous = this.snapshots.get(id);
			this.snapshots.set(id, snap);
			this.record(snap);
			if (previous && previous.state !== snap.state) void this.alert(previous, snap);
		} finally {
			this.inFlight.delete(id);
		}
	}

	state(): HubState {
		return {
			generatedAt: Date.now(),
			pollIntervalSeconds: this.config.pollIntervalSeconds,
			latestRelease: this.latestRelease,
			instances: this.config.instances.map((i) => {
				const snap = this.snapshots.get(i.id) ?? {
					id: i.id,
					name: i.name,
					url: i.url,
					state: "down" as const,
					latencyMs: null,
					version: null,
					checkedAt: 0,
					errors: ["waiting for first poll"],
					services: [],
					deployments: [],
					hosts: [],
				};
				const history = this.history.get(i.id) ?? [];
				const up = history.filter((h) => h.state === "up" || h.state === "degraded").length;
				return {
					...snap,
					history,
					uptimePct: history.length ? Math.round((up / history.length) * 1000) / 10 : null,
				};
			}),
		};
	}

	private record(snap: InstanceSnapshot) {
		const list = this.history.get(snap.id) ?? [];
		list.push({ at: snap.checkedAt, state: snap.state, latencyMs: snap.latencyMs });
		const cutoff = Date.now() - HISTORY_WINDOW_MS;
		while (list.length && list[0].at < cutoff) list.shift();
		this.history.set(snap.id, list);
	}

	private async checkLatestRelease() {
		if (!this.config.checkUpdates || Date.now() - this.lastUpdateCheck < UPDATE_CHECK_MS) return;
		this.lastUpdateCheck = Date.now();
		try {
			const res = await fetch("https://api.github.com/repos/dokploy/dokploy/releases/latest", {
				headers: { accept: "application/vnd.github+json", "user-agent": "dokploy-hub" },
				signal: AbortSignal.timeout(10_000),
			});
			if (res.ok) this.latestRelease = ((await res.json()) as { tag_name?: string }).tag_name ?? null;
		} catch {
			// Offline or rate-limited: try again next hour.
		}
	}

	private async alert(previous: InstanceSnapshot, current: InstanceSnapshot) {
		const url = this.config.alertWebhookUrl;
		if (!url) return;
		const icon = current.state === "up" ? "✅" : current.state === "degraded" ? "⚠️" : "🔴";
		const detail = current.errors[0] ? ` — ${current.errors[0]}` : "";
		const text = `${icon} Dokploy "${current.name}" is ${current.state} (was ${previous.state})${detail}`;
		try {
			// `text` covers Slack/Mattermost/Google Chat, `content` covers Discord.
			await fetch(url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					text,
					content: text,
					instance: current.id,
					state: current.state,
					previousState: previous.state,
					url: current.url,
					errors: current.errors,
				}),
				signal: AbortSignal.timeout(10_000),
			});
		} catch (error) {
			console.error(`[alert] webhook failed: ${(error as Error).message}`);
		}
	}
}
