# Dokploy Hub

A read-only dashboard that watches many [Dokploy](https://github.com/dokploy/dokploy) instances from one place.

It polls each instance's REST API (`/api/<router>.<procedure>`, authenticated with `x-api-key`) from the server side. API keys never reach the browser. It has no runtime dependencies: Node 24 runs the TypeScript directly.

## What you see

- **Summary:** instances online, services in error, failed deployments in the last 24h, hosts reporting metrics, and how many instances are behind the latest Dokploy release.
- **Needs attention:** unreachable instances, bad API keys, services in `error`, services whose latest deploy failed, CPU/memory ≥ 90%, disk ≥ 85%, and containers that are unhealthy, restarting or dead.
- **Per instance:** version, API latency, a 24h availability strip, service counts by status, and for each host (the main Dokploy host plus every remote server) CPU, memory and disk with 1-hour sparklines and the number of running containers.
- **Services:** every application, compose stack and database across all instances, with search and filters. Each one links to its page in Dokploy.
- **Recent deployments:** a combined feed with error messages and durations.
- **Alerts (optional):** a webhook fires when an instance changes state (up, degraded, auth failed, down).

## Dokploy version compatibility

The hub detects what each instance supports and falls back when a newer endpoint is missing.

| Data | Newer Dokploy | Older Dokploy (fallback) |
|---|---|---|
| Services | `overview.services` (since ~Aug 2026) | `project.all` |
| Host metrics | `server.getAgentMetrics`: the Go **agent**, canary only since 2026-12-14 | `server.getServerMetrics`: the `dokploy/monitoring` container (≤ v0.31.x, the paid monitoring feature) |
| Deployments | `deployment.allCentralized` | not shown |
| Containers | `docker.getContainers` (runs `docker ps -a` on each host) | same |

If an instance has neither metrics system enabled, its host shows "monitoring not enabled". Everything else still works.

## Setup

1. **Create an API key on each instance.** In Dokploy, open Settings → API keys. A key belongs to one organization; to watch two organizations on the same instance, add the instance twice with two keys.
   For least privilege, create a member user whose role can only *read* services, deployments, servers, monitoring and docker, and generate the key as that user. The hub only calls read endpoints.
2. **Configure your instances:**
   ```sh
   cp config/instances.example.json config/instances.json
   cp .env.example .env    # put the API keys and HUB_USERNAME/HUB_PASSWORD here
   ```
   In `instances.json`, a value written as `"env:NAME"` is read from the environment, so the file itself holds no secrets. Instead of a file, you can put the whole array in `DOKPLOY_INSTANCES='[...]'`.
3. **Run it:**
   ```sh
   docker compose up -d --build          # or: node --env-file=.env src/server.ts
   ```
   Then open http://localhost:3000.

### Deploying it on Dokploy itself

Create a Compose service that points to this folder's `docker-compose.yml`, or an Application built from the `Dockerfile`. Set the env vars in Dokploy and give `DOKPLOY_INSTANCES` the JSON array. Run it on a different box from the instances it watches: if it lives on an instance that goes down, it goes down too.

### Instance options

| Key | Default | Notes |
|---|---|---|
| `id` | slug of `name` | Must be unique |
| `name` | URL host | Display name |
| `url` | (required) | Panel base URL, without `/api` |
| `apiKey` | (required) | Literal value or `env:VAR` |
| `headers` | `{}` | Extra headers, e.g. Cloudflare Access `CF-Access-Client-Id` / `CF-Access-Client-Secret` |
| `containers` | `true` | Set to `false` to skip `docker ps` on very busy hosts |

### Environment variables

| Variable | Default | |
|---|---|---|
| `PORT` | `3000` | |
| `CONFIG_PATH` | `config/instances.json` | |
| `DOKPLOY_INSTANCES` | (unset) | JSON array. Overrides the config file |
| `POLL_INTERVAL_SECONDS` | `30` | Minimum 10 |
| `REQUEST_TIMEOUT_MS` | `10000` | Applies to each API call |
| `HUB_USERNAME` / `HUB_PASSWORD` | (unset) | Turns on basic auth. **Set these:** the page shows your infrastructure layout |
| `ALERT_WEBHOOK_URL` | (unset) | Receives `{ text, content, instance, state, previousState, url, errors }`. Works with Slack, Discord and Mattermost webhooks |
| `CHECK_UPDATES` | `true` | Checks the latest release tag on GitHub once an hour |

## Development

```sh
npm run mock     # fake Dokploy: canary flavour on :4101, legacy flavour on :4102
CONFIG_PATH=config/instances.mock.json npm run dev
npm test         # node:test against the mock servers
```

## Limitations

- Availability history lives in memory, so a restart clears the 24h strip.
- A service's status is Dokploy's deploy status (`idle` / `running` = deploying / `done` / `error`), not live health. Container state (unhealthy, restarting) covers runtime problems.
- Read-only by design: the hub cannot redeploy or restart anything.
