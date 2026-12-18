const $ = (sel) => document.querySelector(sel);
const SVG_NS = "http://www.w3.org/2000/svg";

const esc = (v) =>
	String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const safeUrl = (u) => (typeof u === "string" && /^https?:\/\//.test(u) ? esc(u) : "#");

const ICONS = {
	good: '<path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm3.3 5.2-4 4.3a.7.7 0 0 1-1 0L4.7 8.8a.7.7 0 1 1 1-1L6.8 9l3.5-3.8a.7.7 0 1 1 1 1Z"/>',
	critical: '<path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm2.7 8.7a.7.7 0 1 1-1 1L8 9l-1.7 1.7a.7.7 0 1 1-1-1L7 8 5.3 6.3a.7.7 0 1 1 1-1L8 7l1.7-1.7a.7.7 0 1 1 1 1L9 8l1.7 1.7Z"/>',
	warning: '<path d="M8.9 1.6a1 1 0 0 0-1.8 0L.9 13.4A1 1 0 0 0 1.8 15h12.4a1 1 0 0 0 .9-1.6L8.9 1.6ZM8 5c.4 0 .7.3.7.7v3.6a.7.7 0 1 1-1.4 0V5.7c0-.4.3-.7.7-.7Zm0 8a.9.9 0 1 1 0-1.8.9.9 0 0 1 0 1.8Z"/>',
	neutral: '<circle cx="8" cy="8" r="4"/>',
};
const STATUS_FILL = { good: "var(--good)", critical: "var(--critical)", warning: "var(--warning)", serious: "var(--serious)", neutral: "var(--neutral)" };

const badge = (kind, label) =>
	`<span class="badge ${kind}"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="${STATUS_FILL[kind]}">${ICONS[kind === "serious" ? "warning" : kind]}</svg>${esc(label)}</span>`;

const INSTANCE_STATE = { up: ["good", "Up"], degraded: ["warning", "Degraded"], auth: ["critical", "Auth failed"], down: ["critical", "Down"] };
const SERVICE_STATE = { done: ["good", "Deployed"], error: ["critical", "Error"], running: ["warning", "Deploying"], idle: ["neutral", "Idle"] };
const DEPLOY_STATE = { done: ["good", "Done"], error: ["critical", "Failed"], running: ["warning", "Running"], cancelled: ["neutral", "Cancelled"] };
const STATE_RANK = { up: 0, degraded: 1, auth: 2, down: 2 };

const ago = (ts) => {
	if (!ts) return "—";
	const t = typeof ts === "number" ? ts : Date.parse(ts);
	if (!Number.isFinite(t)) return "—";
	const s = Math.round((Date.now() - t) / 1000);
	if (s < 60) return `${Math.max(s, 0)}s ago`;
	if (s < 3600) return `${Math.round(s / 60)}m ago`;
	if (s < 86400) return `${Math.round(s / 3600)}h ago`;
	return `${Math.round(s / 86400)}d ago`;
};
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const duration = (a, b) => {
	if (!a || !b) return "—";
	const s = Math.round((Date.parse(b) - Date.parse(a)) / 1000);
	if (!Number.isFinite(s) || s < 0) return "—";
	return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};
const bytes = (n) => {
	if (n == null) return "—";
	const u = ["B", "KB", "MB", "GB", "TB"];
	let i = 0;
	while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
	return `${n.toFixed(n >= 10 || i === 0 ? 0 : 1)} ${u[i]}`;
};
const uptimeText = (s) => (s ? (s >= 86400 ? `${Math.floor(s / 86400)}d` : `${Math.floor(s / 3600)}h`) : null);

const semver = (v) => (String(v ?? "").match(/(\d+)\.(\d+)\.(\d+)/) ?? []).slice(1).map(Number);
const isOlder = (v, latest) => {
	const a = semver(v), b = semver(latest);
	if (a.length < 3 || b.length < 3) return false;
	for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
	return false;
};

const tooltip = $("#tooltip");
const showTip = (html, x, y) => {
	tooltip.innerHTML = html;
	tooltip.hidden = false;
	const r = tooltip.getBoundingClientRect();
	tooltip.style.left = `${Math.min(x + 12, innerWidth - r.width - 8)}px`;
	tooltip.style.top = `${Math.max(y - r.height - 10, 8)}px`;
};
const hideTip = () => { tooltip.hidden = true; };

function meter(label, pctValue, detail) {
	const v = Math.max(0, Math.min(100, pctValue ?? 0));
	const kind = v >= 90 ? "critical" : v >= 75 ? "warning" : null;
	const fill = kind ? STATUS_FILL[kind] : "var(--series-1)";
	const flag = kind ? ` ${badge(kind, v >= 90 ? "high" : "elevated")}` : "";
	return `<div class="meter" title="${esc(detail ?? "")}">
		<span>${esc(label)}</span>
		<span class="v">${pctValue == null ? "—" : `${v.toFixed(1)}%`}${flag}</span>
		<svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
			<rect x="0" y="0" width="100" height="6" rx="3" fill="var(--grid)"/>
			${v > 0 ? `<rect x="0" y="0" width="${Math.max(v, 3)}" height="6" rx="3" fill="${fill}"/>` : ""}
		</svg>
	</div>`;
}

// Single-series line; hover gives a crosshair and the nearest point's value.
function sparkline(container, points, key, label) {
	const data = points.filter((p) => Number.isFinite(p[key]));
	if (data.length < 2) return;
	const W = 300, H = 44, PAD = 3;
	const max = Math.max(100, ...data.map((p) => p[key]));
	const x = (i) => PAD + (i / (data.length - 1)) * (W - PAD * 2);
	const y = (v) => H - PAD - (v / max) * (H - PAD * 2);
	const d = data.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join("");

	const wrap = document.createElement("div");
	wrap.className = "spark";
	wrap.innerHTML = `<span class="spark-label">${esc(label)} · last hour</span>`;
	const svg = document.createElementNS(SVG_NS, "svg");
	svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
	svg.setAttribute("preserveAspectRatio", "none");
	svg.setAttribute("role", "img");
	const vals = data.map((p) => p[key]);
	svg.setAttribute("aria-label", `${label}: min ${Math.min(...vals)}%, max ${Math.max(...vals)}%, latest ${vals.at(-1)}%`);
	svg.innerHTML = `
		<line x1="0" x2="${W}" y1="${y(50)}" y2="${y(50)}" stroke="var(--grid)" stroke-width="1" vector-effect="non-scaling-stroke"/>
		<path d="${d}" fill="none" stroke="var(--series-1)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
		<line class="xh" y1="0" y2="${H}" stroke="var(--text-secondary)" stroke-width="1" vector-effect="non-scaling-stroke" visibility="hidden"/>
		<rect width="${W}" height="${H}" fill="transparent"/>`;
	const xh = svg.querySelector(".xh");
	svg.addEventListener("pointermove", (e) => {
		const r = svg.getBoundingClientRect();
		const i = Math.round(((e.clientX - r.left) / r.width) * (data.length - 1));
		const p = data[Math.max(0, Math.min(data.length - 1, i))];
		const px = x(data.indexOf(p));
		xh.setAttribute("x1", px);
		xh.setAttribute("x2", px);
		xh.setAttribute("visibility", "visible");
		showTip(`${esc(label)} <b>${p[key].toFixed(1)}%</b><br><span class="muted">${p.t ? clock(p.t) : ""}</span>`, e.clientX, e.clientY);
	});
	svg.addEventListener("pointerleave", () => { xh.setAttribute("visibility", "hidden"); hideTip(); });
	wrap.append(svg);
	container.append(wrap);
}

// 24h availability strip: 96 × 15-minute cells, each showing its worst state.
function uptimeStrip(container, history, uptimePct) {
	const BINS = 96, SPAN = 24 * 3600 * 1000, now = Date.now(), size = SPAN / BINS;
	const bins = Array.from({ length: BINS }, () => null);
	for (const h of history) {
		const idx = Math.floor((h.at - (now - SPAN)) / size);
		if (idx < 0 || idx >= BINS) continue;
		if (bins[idx] == null || STATE_RANK[h.state] > STATE_RANK[bins[idx]]) bins[idx] = h.state;
	}
	const fillFor = (s) => (s == null ? "var(--grid)" : s === "up" ? "var(--good)" : s === "degraded" ? "var(--warning)" : "var(--critical)");
	const W = BINS * 4;
	const wrap = document.createElement("div");
	wrap.className = "uptime";
	wrap.innerHTML = `<div class="uptime-row"><span>Availability · 24h (since hub start)</span><span>${uptimePct == null ? "—" : `${uptimePct}%`}</span></div>`;
	const svg = document.createElementNS(SVG_NS, "svg");
	svg.setAttribute("viewBox", `0 0 ${W} 18`);
	svg.setAttribute("preserveAspectRatio", "none");
	svg.setAttribute("role", "img");
	svg.setAttribute("aria-label", `Availability ${uptimePct ?? "unknown"} percent over the recorded window`);
	svg.innerHTML = bins.map((s, i) => `<rect x="${i * 4}" y="0" width="3" height="18" rx="1" fill="${fillFor(s)}"/>`).join("");
	svg.addEventListener("pointermove", (e) => {
		const r = svg.getBoundingClientRect();
		const i = Math.max(0, Math.min(BINS - 1, Math.floor(((e.clientX - r.left) / r.width) * BINS)));
		const start = now - SPAN + i * size;
		const s = bins[i];
		const label = s == null ? "No data" : INSTANCE_STATE[s][1];
		showTip(`${clock(start)}–${clock(start + size)}<br><b>${esc(label)}</b>`, e.clientX, e.clientY);
	});
	svg.addEventListener("pointerleave", hideTip);
	wrap.append(svg);
	container.append(wrap);
}

function renderKpis(state) {
	const inst = state.instances;
	const up = inst.filter((i) => i.state === "up" || i.state === "degraded").length;
	const services = inst.flatMap((i) => i.services);
	const errored = services.filter((s) => s.status === "error").length;
	const dayAgo = Date.now() - 86400_000;
	const deploys = inst.flatMap((i) => i.deployments).filter((d) => Date.parse(d.createdAt) > dayAgo);
	const failed = deploys.filter((d) => d.status === "error").length;
	const hosts = inst.flatMap((i) => i.hosts);
	const outdated = state.latestRelease ? inst.filter((i) => i.version && isOlder(i.version, state.latestRelease)).length : 0;
	const tile = (label, value, sub, status) =>
		`<div class="kpi"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div><div class="sub">${status ?? esc(sub)}</div></div>`;
	$("#kpis").innerHTML = [
		tile("Instances online", `${up}/${inst.length}`, "", up < inst.length ? badge("critical", `${inst.length - up} unreachable`) : badge("good", "all reachable")),
		tile("Services", services.length, "", errored ? badge("critical", `${errored} in error`) : badge("good", "none in error")),
		tile("Deployments · 24h", deploys.length, "", failed ? badge("critical", `${failed} failed`) : badge("good", "no failures")),
		tile("Hosts", hosts.length, `${hosts.filter((h) => h.metrics).length} with metrics`),
		tile("Latest Dokploy", state.latestRelease ?? "—", "", outdated ? badge("warning", `${outdated} instance(s) behind`) : state.latestRelease ? badge("good", "all current") : "update check off"),
	].join("");
}

function collectProblems(state) {
	const out = [];
	const dayAgo = Date.now() - 86400_000;
	for (const i of state.instances) {
		if (i.state !== "up") {
			const [kind, label] = INSTANCE_STATE[i.state];
			out.push({ kind, text: `${i.name}: ${label}`, where: i.errors.join(" · "), link: i.url });
		}
		for (const s of i.services.filter((s) => s.status === "error")) {
			out.push({ kind: "critical", text: `${s.name} is in error`, where: `${i.name} · ${s.projectName} / ${s.environmentName}`, link: s.link });
		}
		const latestByService = new Map();
		for (const d of i.deployments) if (!latestByService.has(d.serviceName)) latestByService.set(d.serviceName, d);
		for (const d of latestByService.values()) {
			if (d.status === "error" && Date.parse(d.createdAt) > dayAgo) {
				out.push({ kind: "critical", text: `Last deploy of ${d.serviceName} failed`, where: `${i.name} · ${ago(d.createdAt)}${d.errorMessage ? ` · ${d.errorMessage}` : ""}`, link: d.link });
			}
		}
		for (const h of i.hosts) {
			const m = h.metrics;
			if (m) {
				for (const [name, v, limit] of [["CPU", m.cpu, 90], ["Memory", m.memPct, 90], ["Disk", m.diskPct, 85]]) {
					if (v >= limit) out.push({ kind: "serious", text: `${name} at ${v.toFixed(1)}% on ${h.name}`, where: i.name, link: i.url });
				}
			}
			for (const c of h.containers?.issues ?? []) {
				out.push({ kind: "serious", text: `Container ${c.name} ${c.state}`, where: `${i.name} · ${h.name} · ${c.status}`, link: i.url });
			}
		}
	}
	return out;
}

function renderProblems(state) {
	const problems = collectProblems(state);
	$("#problems").innerHTML = problems.length
		? problems
				.map((p) => `<li>${badge(p.kind, p.kind === "critical" ? "Critical" : p.kind === "serious" ? "Warning" : "Degraded")}
				<span><a href="${safeUrl(p.link)}" target="_blank" rel="noopener">${esc(p.text)}</a><br><span class="where">${esc(p.where)}</span></span></li>`)
				.join("")
		: `<li>${badge("good", "All clear")} <span class="where">No failing instances, services, deployments or hosts.</span></li>`;
}

function renderInstances(state) {
	const root = $("#instances");
	root.replaceChildren();
	for (const i of state.instances) {
		const [kind, label] = INSTANCE_STATE[i.state];
		const counts = { done: 0, error: 0, running: 0, idle: 0 };
		for (const s of i.services) counts[s.status] = (counts[s.status] ?? 0) + 1;
		const behind = state.latestRelease && i.version && isOlder(i.version, state.latestRelease);
		const card = document.createElement("article");
		card.className = "card";
		card.innerHTML = `
			<div class="card-head">
				<div>
					<h3>${esc(i.name)}</h3>
					<a class="url mono" href="${safeUrl(i.url)}" target="_blank" rel="noopener">${esc(i.url.replace(/^https?:\/\//, ""))}</a>
				</div>
				<div>${badge(kind, label)}</div>
			</div>
			<div class="facts">
				<span>Version <b>${esc(i.version ?? "—")}</b> ${behind ? `<span class="chip update">↑ ${esc(state.latestRelease)}</span>` : ""}</span>
				<span>Latency <b>${i.latencyMs == null ? "—" : `${i.latencyMs} ms`}</b></span>
				<span>Checked <b>${ago(i.checkedAt)}</b></span>
			</div>
			<div class="facts">
				<span>Services <b>${i.services.length}</b></span>
				<span>Deployed <b>${counts.done}</b></span>
				<span>Error <b>${counts.error}</b></span>
				<span>Deploying <b>${counts.running}</b></span>
				<span>Idle <b>${counts.idle}</b></span>
			</div>`;
		uptimeStrip(card, i.history, i.uptimePct);
		if (i.errors.length) {
			const ul = document.createElement("ul");
			ul.className = "errors mono";
			ul.innerHTML = i.errors.map((e) => `<li>${esc(e)}</li>`).join("");
			card.append(ul);
		}
		const hosts = document.createElement("div");
		hosts.className = "hosts";
		for (const h of i.hosts) {
			const el = document.createElement("div");
			el.className = "host";
			const m = h.metrics;
			const c = h.containers;
			el.innerHTML = `
				<div class="host-head">
					<span><b>${esc(h.name)}</b> <span class="muted mono">${esc(h.ip ?? "")}</span></span>
					<span class="muted">${c ? `${c.running}/${c.total} containers running` : ""}${m?.uptime ? ` · up ${uptimeText(m.uptime)}` : ""}</span>
				</div>
				${m ? `<div class="meters">
					${meter("CPU", m.cpu)}
					${meter("Memory", m.memPct, m.memTotal ? `${bytes(m.memUsed)} / ${bytes(m.memTotal)}` : "")}
					${meter("Disk", m.diskPct, m.diskTotal ? `${bytes(m.diskUsed)} / ${bytes(m.diskTotal)}` : "")}
				</div>
				<div class="host-note">${esc(m.os ?? "")}${m.netRx != null ? ` · net ↓ ${bytes(m.netRx)}/s ↑ ${bytes(m.netTx)}/s` : ""} · ${m.source === "agent" ? "Dokploy agent" : "Dokploy monitoring"}, ${ago(m.at)}</div>` : `<div class="host-note">Metrics: ${esc(h.metricsNote ?? "unavailable")}</div>`}
				${!c && h.containersNote && h.containersNote !== "disabled" ? `<div class="host-note">Containers: ${esc(h.containersNote)}</div>` : ""}`;
			if (m?.series?.length > 1) {
				sparkline(el, m.series, "cpu", "CPU %");
				sparkline(el, m.series, "mem", "Memory %");
			}
			hosts.append(el);
		}
		card.append(hosts);
		root.append(card);
	}
}

function renderServices(state) {
	const q = $("#svc-search").value.trim().toLowerCase();
	const inst = $("#svc-instance").value;
	const status = $("#svc-status").value;
	const order = { error: 0, running: 1, done: 2, idle: 3 };
	const rows = state.instances
		.filter((i) => !inst || i.id === inst)
		.flatMap((i) => i.services.map((s) => ({ ...s, instance: i.name })))
		.filter((s) => !status || s.status === status)
		.filter((s) => !q || [s.name, s.appName, s.projectName, s.environmentName, s.serverName, s.instance, s.type].join(" ").toLowerCase().includes(q))
		.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || a.name.localeCompare(b.name));
	$("#services-count").textContent = `(${rows.length})`;
	$("#services").innerHTML = rows.length
		? rows
				.map((s) => {
					const [kind, label] = SERVICE_STATE[s.status] ?? ["neutral", s.status];
					return `<tr>
						<td>${badge(kind, label)}</td>
						<td>${s.link ? `<a href="${safeUrl(s.link)}" target="_blank" rel="noopener">${esc(s.name)}</a>` : esc(s.name)}</td>
						<td class="muted">${esc(s.type)}</td>
						<td>${esc(s.projectName)} <span class="muted">/ ${esc(s.environmentName)}</span></td>
						<td>${esc(s.instance)}</td>
						<td class="muted">${esc(s.serverName ?? "main")}</td>
						<td class="muted">${ago(s.lastDeployAt)}</td>
					</tr>`;
				})
				.join("")
		: `<tr><td colspan="7" class="empty">No services match.</td></tr>`;
}

function renderDeployments(state) {
	const rows = state.instances
		.flatMap((i) => i.deployments.map((d) => ({ ...d, instance: i.name })))
		.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
		.slice(0, 50);
	$("#deployments").innerHTML = rows.length
		? rows
				.map((d) => {
					const [kind, label] = DEPLOY_STATE[d.status] ?? ["neutral", d.status];
					return `<tr>
						<td>${badge(kind, label)}</td>
						<td>${d.link ? `<a href="${safeUrl(d.link)}" target="_blank" rel="noopener">${esc(d.serviceName)}</a>` : esc(d.serviceName)}${d.projectName ? `<br><span class="muted">${esc(d.projectName)}</span>` : ""}</td>
						<td>${esc(d.title)}${d.errorMessage ? `<div class="err">${esc(d.errorMessage)}</div>` : ""}</td>
						<td>${esc(d.instance)}</td>
						<td class="muted" title="${esc(d.createdAt)}">${ago(d.createdAt)}</td>
						<td class="muted">${duration(d.createdAt, d.finishedAt)}</td>
					</tr>`;
				})
				.join("")
		: `<tr><td colspan="6" class="empty">No deployments reported.</td></tr>`;
}

function syncInstanceFilter(state) {
	const select = $("#svc-instance");
	const existing = new Set([...select.options].map((o) => o.value));
	for (const i of state.instances) {
		if (!existing.has(i.id)) select.add(new Option(i.name, i.id));
	}
}

let current = null;
let timer = null;

function render(state) {
	current = state;
	hideTip();
	syncInstanceFilter(state);
	renderKpis(state);
	renderProblems(state);
	renderInstances(state);
	renderServices(state);
	renderDeployments(state);
	$("#updated").textContent = `Updated ${clock(state.generatedAt)} · every ${state.pollIntervalSeconds}s`;
}

async function load(force = false) {
	const btn = $("#refresh");
	btn.disabled = true;
	try {
		const res = await fetch(force ? "/api/refresh" : "/api/state", { method: force ? "POST" : "GET" });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		render(await res.json());
	} catch (error) {
		$("#updated").textContent = `Hub unreachable (${error.message}) — retrying`;
	} finally {
		btn.disabled = false;
		clearTimeout(timer);
		timer = setTimeout(load, Math.max(10, current?.pollIntervalSeconds ?? 30) * 1000);
	}
}

$("#refresh").addEventListener("click", () => load(true));
for (const id of ["#svc-search", "#svc-instance", "#svc-status"]) {
	$(id).addEventListener("input", () => current && renderServices(current));
}
const savedTheme = localStorage.getItem("hub-theme");
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
$("#theme").addEventListener("click", () => {
	const dark = document.documentElement.dataset.theme
		? document.documentElement.dataset.theme === "dark"
		: matchMedia("(prefers-color-scheme: dark)").matches;
	document.documentElement.dataset.theme = dark ? "light" : "dark";
	localStorage.setItem("hub-theme", document.documentElement.dataset.theme);
});
setInterval(() => current && renderKpis(current), 60_000);
load();
