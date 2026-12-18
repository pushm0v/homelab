import assert from "node:assert/strict";
import type { Server } from "node:http";
import { after, before, describe, it } from "node:test";
import { collectInstance } from "../src/collector.ts";
import { parseInstances } from "../src/config.ts";
import { createApp } from "../src/server.ts";
import { Hub } from "../src/hub.ts";
import { startMockDokploy } from "./mock-dokploy.ts";

const servers: Server[] = [];
const instance = (port: number, apiKey: string, extra: Record<string, unknown> = {}) =>
	parseInstances([{ name: `mock-${port}`, url: `http://127.0.0.1:${port}`, apiKey, ...extra }])[0];

before(async () => {
	servers.push(await startMockDokploy({ port: 4201, flavor: "canary", apiKey: "k1" }));
	servers.push(await startMockDokploy({ port: 4202, flavor: "legacy", apiKey: "k2" }));
});
after(() => {
	for (const s of servers) s.close();
});

describe("collectInstance", () => {
	it("reads a canary instance via overview.services and agent metrics", async () => {
		const snap = await collectInstance(instance(4201, "k1"), 5000);
		assert.equal(snap.state, "up", snap.errors.join("; "));
		assert.equal(snap.version, "v0.31.12");
		assert.equal(snap.services.length, 5);
		assert.equal(snap.services.find((s) => s.name === "api")?.status, "error");
		assert.match(snap.services[0].link ?? "", /\/dashboard\/project\/p1\/environment\/env1\/services\/application\/app1$/);
		assert.equal(snap.deployments[0].status, "running");
		assert.equal(snap.hosts.length, 2);
		const main = snap.hosts[0];
		assert.equal(main.metrics?.source, "agent");
		assert.equal(main.metrics?.diskPct, 42);
		assert.equal(main.metrics?.series.length, 60);
		assert.equal(snap.hosts[1].containers?.issues[0].state, "restarting");
	});

	it("falls back to project.all and legacy monitoring on older instances", async () => {
		const snap = await collectInstance(instance(4202, "k2"), 5000);
		assert.equal(snap.state, "up", snap.errors.join("; "));
		assert.equal(snap.services.length, 5);
		assert.equal(snap.services.find((s) => s.type === "compose")?.status, "running");
		const main = snap.hosts[0];
		assert.equal(main.metrics?.source, "legacy");
		assert.equal(main.metrics?.diskPct, 91.2);
		assert.ok(main.metrics!.series[0].t < main.metrics!.series.at(-1)!.t, "series sorted oldest first");
	});

	it("reports a bad API key as auth, not down", async () => {
		const snap = await collectInstance(instance(4201, "wrong"), 5000);
		assert.equal(snap.state, "auth");
	});

	it("reports an unreachable instance as down", async () => {
		const snap = await collectInstance(instance(4299, "x"), 2000);
		assert.equal(snap.state, "down");
		assert.match(snap.errors[0], /ECONNREFUSED/);
	});

	it("skips docker calls when containers is false", async () => {
		const snap = await collectInstance(instance(4201, "k1", { containers: false }), 5000);
		assert.equal(snap.hosts[0].containers, null);
		assert.equal(snap.hosts[0].containersNote, "disabled");
	});
});

describe("config", () => {
	it("resolves env: secrets and rejects duplicates", () => {
		process.env.TEST_KEY = "secret";
		const [i] = parseInstances([{ name: "Home Lab", url: "https://a.example/", apiKey: "env:TEST_KEY" }]);
		assert.equal(i.apiKey, "secret");
		assert.equal(i.id, "home-lab");
		assert.equal(i.url, "https://a.example");
		assert.throws(() => parseInstances([{ name: "a", url: "https://a", apiKey: "k" }, { name: "A", url: "https://b", apiKey: "k" }]), /duplicate/);
		assert.throws(() => parseInstances([{ url: "https://a", apiKey: "env:NOPE_NOT_SET" }]), /NOPE_NOT_SET/);
	});
});

describe("http server", () => {
	it("enforces basic auth and serves aggregated state", async () => {
		const config = {
			port: 0,
			pollIntervalSeconds: 30,
			requestTimeoutMs: 5000,
			checkUpdates: false,
			alertWebhookUrl: null,
			auth: { username: "admin", password: "pw" },
			instances: [instance(4201, "k1"), instance(4202, "k2")],
		};
		const hub = new Hub(config);
		await hub.pollAll();
		const server = createApp(config, hub).listen(0);
		await new Promise((r) => server.once("listening", r));
		const { port } = server.address() as { port: number };
		try {
			assert.equal((await fetch(`http://127.0.0.1:${port}/api/state`)).status, 401);
			assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
			const auth = { authorization: `Basic ${Buffer.from("admin:pw").toString("base64")}` };
			const state = await (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: auth })).json();
			assert.equal(state.instances.length, 2);
			assert.equal(state.instances[0].uptimePct, 100);
			assert.ok(!JSON.stringify(state).includes("k1"), "API keys never reach the browser");
			assert.equal((await fetch(`http://127.0.0.1:${port}/../src/config.ts`, { headers: auth })).status, 404);
		} finally {
			server.close();
		}
	});
});
