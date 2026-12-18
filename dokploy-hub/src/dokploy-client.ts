import type { InstanceConfig } from "./config.ts";

export class DokployError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

/** Thin wrapper over Dokploy's OpenAPI layer (`/api/<router>.<procedure>`). */
export class DokployClient {
	private instance: InstanceConfig;
	private timeoutMs: number;

	constructor(instance: InstanceConfig, timeoutMs: number) {
		this.instance = instance;
		this.timeoutMs = timeoutMs;
	}

	async get<T>(procedure: string, params: Record<string, string | undefined> = {}): Promise<T> {
		const url = new URL(`${this.instance.url}/api/${procedure}`);
		for (const [k, v] of Object.entries(params)) {
			if (v !== undefined) url.searchParams.set(k, v);
		}
		let res: Response;
		try {
			res = await fetch(url, {
				headers: {
					accept: "application/json",
					"x-api-key": this.instance.apiKey,
					...this.instance.headers,
				},
				signal: AbortSignal.timeout(this.timeoutMs),
				redirect: "manual",
			});
		} catch (error) {
			const cause = (error as Error & { cause?: { code?: string } }).cause;
			const reason = (error as Error).name === "TimeoutError" ? "timed out" : (cause?.code ?? (error as Error).message);
			throw new DokployError(0, `${procedure}: ${reason}`);
		}
		const text = await res.text();
		if (!res.ok) {
			let message = text.slice(0, 200);
			try {
				message = JSON.parse(text).message ?? message;
			} catch {}
			if (res.status >= 300 && res.status < 400) {
				message = `redirected to ${res.headers.get("location")} (is an auth proxy in front? set "headers")`;
			}
			throw new DokployError(res.status, `${procedure}: ${res.status} ${message}`);
		}
		try {
			return JSON.parse(text) as T;
		} catch {
			throw new DokployError(res.status, `${procedure}: response is not JSON (wrong URL or proxy login page?)`);
		}
	}
}

// trpc-openapi answers 404 for procedures the instance's version doesn't have.
export const isMissingProcedure = (error: unknown) =>
	error instanceof DokployError && (error.status === 404 || error.status === 405);
