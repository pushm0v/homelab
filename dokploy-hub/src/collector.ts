import type { InstanceConfig } from "./config.ts";
import { DokployClient, DokployError, isMissingProcedure } from "./dokploy-client.ts";

export type ServiceType = "application" | "compose" | "postgres" | "mysql" | "mariadb" | "mongo" | "redis" | "libsql";

export interface ServiceRow {
	id: string;
	type: ServiceType;
	name: string;
	appName: string | null;
	status: string;
	projectName: string;
	environmentName: string;
	serverName: string | null;
	lastDeployAt: string | null;
	link: string | null;
}

export interface DeploymentRow {
	id: string;
	title: string;
	status: string;
	createdAt: string;
	finishedAt: string | null;
	errorMessage: string | null;
	serviceName: string;
	projectName: string | null;
	serverName: string | null;
	link: string | null;
}

export interface HostMetrics {
	source: "agent" | "legacy";
	at: number;
	cpu: number;
	memPct: number;
	memUsed: number | null;
	memTotal: number | null;
	diskPct: number;
	diskUsed: number | null;
	diskTotal: number | null;
	netRx: number | null;
	netTx: number | null;
	uptime: number | null;
	os: string | null;
	series: { t: number; cpu: number; mem: number }[];
}

export interface ContainerIssue {
	name: string;
	state: string;
	status: string;
}

export interface HostRow {
	id: string | null;
	name: string;
	ip: string | null;
	metrics: HostMetrics | null;
	metricsNote: string | null;
	containers: { total: number; running: number; issues: ContainerIssue[] } | null;
	containersNote: string | null;
}

export interface InstanceSnapshot {
	id: string;
	name: string;
	url: string;
	state: "up" | "degraded" | "auth" | "down";
	latencyMs: number | null;
	version: string | null;
	checkedAt: number;
	errors: string[];
	services: ServiceRow[];
	deployments: DeploymentRow[];
	hosts: HostRow[];
}

const SERVICE_KEYS: Record<string, ServiceType> = {
	applications: "application",
	compose: "compose",
	postgres: "postgres",
	mysql: "mysql",
	mariadb: "mariadb",
	mongo: "mongo",
	redis: "redis",
	libsql: "libsql",
};

const RECENT_DEPLOYMENTS = 40;

const pct = (used: number, total: number) => (total > 0 ? Math.round((used / total) * 1000) / 10 : 0);
const toNum = (v: unknown) => {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
};
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

type AnyRecord = Record<string, any>;

export async function collectInstance(instance: InstanceConfig, timeoutMs: number): Promise<InstanceSnapshot> {
	const client = new DokployClient(instance, timeoutMs);
	const snap: InstanceSnapshot = {
		id: instance.id,
		name: instance.name,
		url: instance.url,
		state: "up",
		latencyMs: null,
		version: null,
		checkedAt: Date.now(),
		errors: [],
		services: [],
		deployments: [],
		hosts: [],
	};
	const serviceLink = (type: string, id: string, projectId?: string | null, environmentId?: string | null) =>
		projectId && environmentId
			? `${instance.url}/dashboard/project/${projectId}/environment/${environmentId}/services/${type}/${id}`
			: null;

	const started = performance.now();
	try {
		snap.version = await client.get<string>("settings.getDokployVersion");
		snap.latencyMs = Math.round(performance.now() - started);
	} catch (error) {
		snap.errors.push(errMsg(error));
		const status = error instanceof DokployError ? error.status : 0;
		snap.state = status === 401 || status === 403 ? "auth" : "down";
		return snap;
	}

	const soft = (label: string) => (error: unknown) => {
		snap.errors.push(`${label}: ${errMsg(error)}`);
		snap.state = "degraded";
		return null;
	};

	const [health, services, servers, deployments] = await Promise.all([
		client.get<{ status: string }>("settings.health").catch(soft("health")),
		loadServices(client, serviceLink).catch(soft("services")),
		client.get<AnyRecord[]>("server.all").catch((e) => (isMissingProcedure(e) ? [] : soft("servers")(e))),
		loadDeployments(client, serviceLink).catch(soft("deployments")),
	]);

	if (health && health.status !== "ok") {
		snap.errors.push(`health: database reported "${health.status}"`);
		snap.state = "degraded";
	}
	snap.services = services ?? [];
	snap.deployments = deployments ?? [];

	const legacyLocal = await client
		.get<AnyRecord>("user.getMetricsToken")
		.then((m) => ({ ip: m?.serverIp ?? null, config: m?.metricsConfig?.server ?? null }))
		.catch(() => ({ ip: null, config: null }));

	const hostDefs = [
		{ id: null, name: "Dokploy (main)", ip: legacyLocal.ip, legacy: legacyLocal.config },
		...(servers ?? []).map((s) => ({
			id: s.serverId as string,
			name: s.name as string,
			ip: (s.ipAddress as string) ?? null,
			legacy: s.metricsConfig?.server ?? null,
		})),
	];

	snap.hosts = await Promise.all(
		hostDefs.map(async (def): Promise<HostRow> => {
			const [metrics, containers] = await Promise.all([
				loadMetrics(client, def.id, def.ip, def.legacy),
				instance.containers ? loadContainers(client, def.id) : Promise.resolve({ value: null, note: "disabled" }),
			]);
			return {
				id: def.id,
				name: def.name,
				ip: def.ip,
				metrics: metrics.value,
				metricsNote: metrics.note,
				containers: containers.value,
				containersNote: containers.note,
			};
		}),
	);

	return snap;
}

async function loadServices(
	client: DokployClient,
	link: (type: string, id: string, p?: string | null, e?: string | null) => string | null,
): Promise<ServiceRow[]> {
	try {
		const rows = await client.get<AnyRecord[]>("overview.services");
		return rows.map((r) => ({
			id: r.id,
			type: r.type,
			name: r.name,
			appName: r.appName ?? null,
			status: r.status ?? "idle",
			projectName: r.projectName,
			environmentName: r.environmentName,
			serverName: r.serverName ?? null,
			lastDeployAt: r.lastDeployAt ?? null,
			link: link(r.type, r.id, r.projectId, r.environmentId),
		}));
	} catch (error) {
		if (!isMissingProcedure(error)) throw error;
	}

	// Instances older than the Overview page (pre ~v0.25): walk project.all instead.
	const projects = await client.get<AnyRecord[]>("project.all");
	const rows: ServiceRow[] = [];
	for (const project of projects) {
		const envs: AnyRecord[] = project.environments ?? [{ name: "production", ...project }];
		for (const env of envs) {
			for (const [key, type] of Object.entries(SERVICE_KEYS)) {
				for (const svc of (env[key] as AnyRecord[]) ?? []) {
					const id = svc[`${type}Id`];
					rows.push({
						id,
						type,
						name: svc.name,
						appName: svc.appName ?? null,
						status: svc.applicationStatus ?? svc.composeStatus ?? "idle",
						projectName: project.name,
						environmentName: env.name ?? "production",
						serverName: svc.server?.name ?? null,
						lastDeployAt: null,
						link: link(type, id, project.projectId, env.environmentId),
					});
				}
			}
		}
	}
	return rows;
}

async function loadDeployments(
	client: DokployClient,
	link: (type: string, id: string, p?: string | null, e?: string | null) => string | null,
): Promise<DeploymentRow[]> {
	let rows: AnyRecord[];
	try {
		rows = await client.get<AnyRecord[]>("deployment.allCentralized");
	} catch (error) {
		if (isMissingProcedure(error)) return [];
		throw error;
	}
	return rows
		.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
		.slice(0, RECENT_DEPLOYMENTS)
		.map((d) => {
			const owner = d.application ?? d.compose ?? null;
			const type = d.application ? "application" : "compose";
			const ownerId = d.application?.applicationId ?? d.compose?.composeId;
			const env = owner?.environment;
			return {
				id: d.deploymentId,
				title: d.title ?? "",
				status: d.status ?? "running",
				createdAt: d.createdAt,
				finishedAt: d.finishedAt ?? null,
				errorMessage: d.errorMessage ?? null,
				serviceName: owner?.name ?? "unknown",
				projectName: env?.project?.name ?? null,
				serverName: owner?.server?.name ?? d.server?.name ?? null,
				link: ownerId ? link(type, ownerId, env?.project?.projectId, env?.environmentId) : null,
			};
		});
}

async function loadMetrics(
	client: DokployClient,
	serverId: string | null,
	ip: string | null,
	legacy: AnyRecord | null,
): Promise<{ value: HostMetrics | null; note: string | null }> {
	let agentMissing = false;
	try {
		const data = await client.get<AnyRecord>("server.getAgentMetrics", {
			serverId: serverId ?? undefined,
			range: "1h",
		});
		const points: AnyRecord[] = data.points ?? [];
		const last = points[points.length - 1];
		if (last) {
			return {
				value: {
					source: "agent",
					at: last.timestamp,
					cpu: Math.round(toNum(last.cpu) * 10) / 10,
					memPct: pct(toNum(last.memUsed), toNum(last.memTotal)),
					memUsed: toNum(last.memUsed),
					memTotal: toNum(last.memTotal),
					diskPct: pct(toNum(last.diskUsed), toNum(last.diskTotal)),
					diskUsed: toNum(last.diskUsed),
					diskTotal: toNum(last.diskTotal),
					netRx: toNum(last.netRx),
					netTx: toNum(last.netTx),
					uptime: toNum(last.uptime) || null,
					os: data.info?.os ?? null,
					series: points.map((p) => ({
						t: toNum(p.timestamp),
						cpu: Math.round(toNum(p.cpu) * 10) / 10,
						mem: pct(toNum(p.memUsed), toNum(p.memTotal)),
					})),
				},
				note: null,
			};
		}
		if (data.enabled) return { value: null, note: "agent enabled, no data in the last hour" };
		agentMissing = true;
	} catch (error) {
		if (!isMissingProcedure(error)) return { value: null, note: errMsg(error) };
		agentMissing = true;
	}

	// Releases up to v0.31.x use the older dokploy/monitoring container instead of the agent.
	if (agentMissing && legacy?.token && legacy?.port && ip) {
		try {
			const raw = await client.get<AnyRecord[]>("server.getServerMetrics", {
				url: `http://${ip}:${legacy.port}/metrics`,
				token: legacy.token,
				dataPoints: "60",
			});
			const points = [...raw].sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
			const last = points[points.length - 1];
			if (last) {
				const memTotalGB = toNum(last.memTotal);
				const diskTotalGB = toNum(last.totalDisk);
				const GB = 1024 ** 3;
				return {
					value: {
						source: "legacy",
						at: Date.parse(last.timestamp) || Date.now(),
						cpu: toNum(last.cpu),
						memPct: toNum(last.memUsed),
						memUsed: toNum(last.memUsedGB) * GB || null,
						memTotal: memTotalGB * GB || null,
						diskPct: toNum(last.diskUsed),
						diskUsed: diskTotalGB ? (toNum(last.diskUsed) / 100) * diskTotalGB * GB : null,
						diskTotal: diskTotalGB * GB || null,
						netRx: null,
						netTx: null,
						uptime: toNum(last.uptime) || null,
						os: last.distro || last.os || null,
						series: points.map((p) => ({
							t: Date.parse(p.timestamp) || 0,
							cpu: toNum(p.cpu),
							mem: toNum(p.memUsed),
						})),
					},
					note: null,
				};
			}
		} catch (error) {
			return { value: null, note: `legacy monitoring: ${errMsg(error)}` };
		}
	}
	return { value: null, note: "monitoring not enabled on this host" };
}

async function loadContainers(
	client: DokployClient,
	serverId: string | null,
): Promise<{ value: HostRow["containers"]; note: string | null }> {
	try {
		const rows = await client.get<AnyRecord[]>("docker.getContainers", { serverId: serverId ?? undefined });
		const issues: ContainerIssue[] = [];
		let running = 0;
		for (const c of rows) {
			const state = String(c.state ?? "").toLowerCase();
			const status = String(c.status ?? "");
			if (state === "running") running++;
			if (/unhealthy/i.test(status) || state === "restarting" || state === "dead") {
				issues.push({ name: c.name, state, status });
			}
		}
		return { value: { total: rows.length, running, issues }, note: null };
	} catch (error) {
		return { value: null, note: errMsg(error) };
	}
}
