// Fake Dokploy API for local development and tests.
// flavor "canary": overview.services + agent metrics. flavor "legacy": project.all + dokploy/monitoring metrics.
import { createServer, type Server } from "node:http";

export type Flavor = "canary" | "legacy";

const now = Date.now();
const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
const MIN = 60_000;

const wave = (i: number, base: number, amp: number) => Math.round((base + amp * Math.sin(i / 6) + Math.random() * 4) * 10) / 10;

const deployments = [
	{ deploymentId: "d1", title: "Rebuild from main", status: "done", createdAt: iso(5 * MIN), finishedAt: iso(3 * MIN), application: { applicationId: "app1", name: "web", environment: { environmentId: "env1", name: "production", project: { projectId: "p1", name: "Website" } }, server: null } },
	{ deploymentId: "d2", title: "Push to main: bump deps", status: "error", errorMessage: "Build failed: exit code 1 (npm ci)", createdAt: iso(40 * MIN), finishedAt: iso(38 * MIN), application: { applicationId: "app2", name: "api", environment: { environmentId: "env1", name: "production", project: { projectId: "p1", name: "Website" } }, server: { name: "edge-1" } } },
	{ deploymentId: "d3", title: "Manual deploy", status: "running", createdAt: iso(MIN), finishedAt: null, compose: { composeId: "c1", name: "monitoring-stack", environment: { environmentId: "env2", name: "staging", project: { projectId: "p2", name: "Ops" } }, server: null } },
];

const services = [
	{ id: "app1", type: "application", name: "web", appName: "website-web-x1", status: "done", projectId: "p1", projectName: "Website", environmentId: "env1", environmentName: "production", serverId: null, serverName: null, lastDeployAt: iso(5 * MIN) },
	{ id: "app2", type: "application", name: "api", appName: "website-api-x2", status: "error", projectId: "p1", projectName: "Website", environmentId: "env1", environmentName: "production", serverId: "srv1", serverName: "edge-1", lastDeployAt: iso(40 * MIN) },
	{ id: "pg1", type: "postgres", name: "db", appName: "website-db-x3", status: "done", projectId: "p1", projectName: "Website", environmentId: "env1", environmentName: "production", serverId: null, serverName: null, lastDeployAt: null },
	{ id: "c1", type: "compose", name: "monitoring-stack", appName: "ops-mon-x4", status: "running", projectId: "p2", projectName: "Ops", environmentId: "env2", environmentName: "staging", serverId: null, serverName: null, lastDeployAt: iso(MIN) },
	{ id: "r1", type: "redis", name: "cache", appName: "ops-cache-x5", status: "idle", projectId: "p2", projectName: "Ops", environmentId: "env2", environmentName: "staging", serverId: null, serverName: null, lastDeployAt: null },
];

const projectAll = [
	{
		projectId: "p1", name: "Website",
		environments: [{ environmentId: "env1", name: "production", applications: [{ applicationId: "app1", name: "web", applicationStatus: "done" }, { applicationId: "app2", name: "api", applicationStatus: "error" }], postgres: [{ postgresId: "pg1", name: "db", applicationStatus: "done" }], compose: [] }],
	},
	{
		projectId: "p2", name: "Ops",
		environments: [{ environmentId: "env2", name: "staging", applications: [], compose: [{ composeId: "c1", name: "monitoring-stack", composeStatus: "running" }], redis: [{ redisId: "r1", name: "cache", applicationStatus: "idle" }] }],
	},
];

const containers = (serverId: string | null) => [
	{ containerId: "a1", name: "website-web-x1.1.abc", state: "running", status: "Up 2 hours (healthy)" },
	{ containerId: "a2", name: "website-db-x3.1.def", state: "running", status: "Up 3 days" },
	...(serverId ? [{ containerId: "a3", name: "website-api-x2.1.ghi", state: "restarting", status: "Restarting (1) 5 seconds ago" }] : []),
	{ containerId: "a4", name: "dokploy-traefik", state: "running", status: "Up 3 days" },
];

const agentMetrics = (cpuBase: number, diskUsed: number) => ({
	enabled: true,
	ip: "10.0.0.10",
	info: { hostname: "node", os: "Ubuntu 24.04 LTS", kernel: "6.8.0", arch: "amd64", cpuModel: "AMD EPYC", cpuCores: 4 },
	points: Array.from({ length: 60 }, (_, i) => ({
		timestamp: now - (59 - i) * MIN,
		cpu: wave(i, cpuBase, 10),
		load: [0.4, 0.3, 0.2],
		memUsed: 5.2e9 + Math.sin(i / 8) * 4e8,
		memTotal: 8.3e9,
		diskUsed,
		diskTotal: 100e9,
		netRx: 140_000,
		netTx: 92_000,
		uptime: 618_655,
	})),
	docker: { cpu: [], memory: [], network: [] },
});

const legacyMetrics = Array.from({ length: 60 }, (_, i) => ({
	timestamp: new Date(now - i * MIN).toISOString(),
	cpu: String(wave(i, 22, 8)),
	cpuModel: "Intel N100",
	cpuCores: 4,
	os: "linux",
	distro: "Debian 12",
	memUsed: String(wave(i, 61, 3)),
	memUsedGB: "9.8",
	memTotal: "16",
	uptime: 1_209_600,
	diskUsed: "91.2",
	totalDisk: "256",
	networkIn: "0",
	networkOut: "0",
}));

export function startMockDokploy(opts: { port: number; flavor: Flavor; apiKey: string; version?: string }): Promise<Server> {
	const routes: Record<string, (q: URLSearchParams) => unknown> = {
		"settings.getDokployVersion": () => opts.version ?? (opts.flavor === "canary" ? "v0.31.12" : "v0.29.4"),
		"settings.health": () => ({ status: "ok" }),
		"server.all": () => [{ serverId: "srv1", name: "edge-1", ipAddress: "10.0.0.21", metricsConfig: { server: { port: 4500, token: "remote-token" } } }],
		"docker.getContainers": (q) => containers(q.get("serverId")),
		"project.all": () => projectAll,
		"deployment.allCentralized": () => deployments,
		"user.getMetricsToken": () => ({ serverIp: "10.0.0.10", metricsConfig: { server: { port: 4500, token: "local-token" } } }),
	};
	if (opts.flavor === "canary") {
		routes["overview.services"] = () => services;
		routes["server.getAgentMetrics"] = (q) => (q.get("serverId") ? agentMetrics(71, 88e9) : agentMetrics(18, 42e9));
	} else {
		routes["server.getServerMetrics"] = (q) => {
			if (!q.get("token")) throw new Error("token required");
			return legacyMetrics;
		};
	}

	const server = createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://localhost");
		const send = (status: number, body: unknown) => {
			res.writeHead(status, { "content-type": "application/json" });
			res.end(JSON.stringify(body));
		};
		if (req.headers["x-api-key"] !== opts.apiKey) return send(401, { message: "Unauthorized" });
		const handler = routes[url.pathname.replace(/^\/api\//, "")];
		if (!handler) return send(404, { message: "Not found", code: "NOT_FOUND" });
		try {
			send(200, handler(url.searchParams));
		} catch (error) {
			send(500, { message: (error as Error).message });
		}
	});
	return new Promise((resolve) => server.listen(opts.port, "127.0.0.1", () => resolve(server)));
}

if (import.meta.main) {
	await startMockDokploy({ port: 4101, flavor: "canary", apiKey: "canary-key" });
	await startMockDokploy({ port: 4102, flavor: "legacy", apiKey: "legacy-key" });
	console.log("mock Dokploy: canary on :4101 (key canary-key), legacy on :4102 (key legacy-key)");
}
