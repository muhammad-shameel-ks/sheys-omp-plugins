/**
 * `/usage` for Antigravity, backed by the official `agy usage --json` command.
 *
 * The CLI owns authentication and quota endpoints, so this extension never
 * reads, stores, or forwards Antigravity OAuth tokens itself.
 */
import { execFile } from "node:child_process";
import { resolveAgyBinary } from "./client.ts";

const PROVIDER_ID = "gemini-agent";
const SUMMARY_WINDOW_MINS: Record<string, number> = {
	"5h": 5 * 60,
	weekly: 7 * 24 * 60,
};

export interface UsageCredentialLike {
	type?: string;
	accessToken?: string;
	refreshToken?: string;
	expiresAt?: number;
	accountId?: string;
	projectId?: string;
	email?: string;
}

export interface UsageFetchParams {
	provider: string;
	credential: UsageCredentialLike;
	baseUrl?: string;
	signal?: AbortSignal;
}

export interface UsageFetchContext {
	fetch: typeof fetch;
	logger?: unknown;
}

export interface UsageLimitLike {
	id: string;
	label: string;
	scope: {
		provider: string;
		accountId?: string;
		projectId?: string;
		windowId?: string;
		shared?: boolean;
		sharedGroup?: string;
	};
	window?: { id: string; label: string; durationMs?: number; resetsAt?: number };
	amount: {
		used?: number;
		limit?: number;
		remaining?: number;
		usedFraction?: number;
		remainingFraction?: number;
		unit: string;
	};
	status?: "ok" | "warning" | "exhausted" | "unknown";
}

export interface UsageReportLike {
	provider: string;
	fetchedAt: number;
	limits: UsageLimitLike[];
	metadata?: Record<string, unknown>;
	raw?: unknown;
}

function rec(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function str(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function clamp01(n: number): number {
	return Math.min(1, Math.max(0, n));
}

function statusFor(remainingFraction: number): UsageLimitLike["status"] {
	if (remainingFraction <= 0) return "exhausted";
	if (remainingFraction < 0.2) return "warning";
	return "ok";
}

function makeLimit(
	id: string,
	label: string,
	remainingFraction: number,
	resetTime: string | undefined,
	windowKind: "weekly" | "session" | "other",
	durationMins: number | undefined,
	shared: boolean,
	accountId?: string,
): UsageLimitLike {
	const remaining = clamp01(remainingFraction);
	const resetsAt = resetTime ? Date.parse(resetTime) : Number.NaN;
	const windowLabel = windowKind === "weekly" ? "Weekly" : windowKind === "session" ? "5 hours" : "Quota";
	return {
		id,
		label,
		scope: {
			provider: PROVIDER_ID,
			accountId,
			windowId: windowKind,
			shared: shared || undefined,
			sharedGroup: shared ? "3p" : undefined,
		},
		window: {
			id: windowKind,
			label: windowLabel,
			durationMs: durationMins ? durationMins * 60_000 : undefined,
			resetsAt: Number.isFinite(resetsAt) ? resetsAt : undefined,
		},
		amount: { usedFraction: 1 - remaining, remainingFraction: remaining, unit: "percent" },
		status: statusFor(remaining),
	};
}

/** Untouched summary buckets report a rolling full-window reset; hide it. */
function resetTimeFor(
	remaining: number,
	reset: string | undefined,
	durationMins: number | undefined,
	requestedAt: number,
): string | undefined {
	if (remaining !== 1 || reset === undefined || durationMins === undefined) return reset;
	const untouched = Math.abs(Date.parse(reset) - requestedAt - durationMins * 60_000) <= 60_000;
	return untouched ? undefined : reset;
}

/**
 * Parses `agy usage --json` output.
 *
 * The envelope carries `command.data.groups[].buckets[]` with
 * `remaining_fraction` and `reset_time`; `response` is the same data rendered as
 * text. Groups are e.g. "Gemini Models", buckets `gemini-weekly`, `gemini-5h`,
 * or `3p-*` for the shared Claude & GPT allowance.
 */
export function parseUsageCliPayload(payload: unknown, requestedAt: number, accountId?: string): UsageLimitLike[] {
	const root = rec(payload);
	const data = rec(rec(root?.command)?.data);
	const rawGroups = Array.isArray(data?.groups)
		? data.groups
		: Array.isArray(root?.groups)
			? root.groups
			: [];
	const limits = new Map<string, UsageLimitLike>();

	for (const rawGroup of rawGroups) {
		const group = rec(rawGroup);
		if (!group) continue;
		const groupName = str(group.name)?.trim();
		const buckets = Array.isArray(group.buckets) ? group.buckets : [];
		for (const rawBucket of buckets) {
			const bucket = rec(rawBucket);
			if (!bucket || bucket.disabled === true) continue;
			const remaining =
				typeof bucket.remaining_fraction === "number"
					? bucket.remaining_fraction
					: typeof bucket.remainingFraction === "number"
						? bucket.remainingFraction
						: Number.NaN;
			if (!Number.isFinite(remaining)) continue;

			const bucketId = str(bucket.id) ?? `${groupName ?? "quota"}-${str(bucket.window) ?? "window"}`;
			const windowName = str(bucket.window)?.toLowerCase();
			const kind = windowName === "weekly" ? "weekly" : windowName === "5h" ? "session" : "other";
			const durationMins = windowName ? SUMMARY_WINDOW_MINS[windowName] : undefined;
			const shared = bucketId.startsWith("3p-");
			const family = groupName || (bucketId.startsWith("gemini-") ? "Gemini" : shared ? "Claude & GPT (shared)" : bucketId);
			const kindLabel =
				kind === "weekly" ? "Weekly" : kind === "session" ? "5-hour" : str(bucket.name)?.trim() || "Quota";
			const reset = resetTimeFor(clamp01(remaining), str(bucket.reset_time) ?? str(bucket.resetTime), durationMins, requestedAt);
			const limit = makeLimit(
				bucketId,
				`${family} · ${kindLabel}`,
				remaining,
				reset,
				kind,
				durationMins,
				shared,
				accountId,
			);
			const prior = limits.get(bucketId);
			if (!prior || (limit.amount.remainingFraction ?? 1) < (prior.amount.remainingFraction ?? 1)) {
				limits.set(bucketId, limit);
			}
		}
	}
	return [...limits.values()];
}

function runAgyUsage(signal?: AbortSignal): Promise<unknown> {
	const binary = resolveAgyBinary();
	const { promise, resolve, reject } = Promise.withResolvers<unknown>();
	execFile(
		binary,
		["usage", "--json"],
		{ timeout: 30_000, maxBuffer: 4 * 1024 * 1024, encoding: "utf8", signal },
		(error, stdout) => {
			if (error) {
				reject(error);
				return;
			}
			try {
				resolve(JSON.parse(stdout));
			} catch (parseError) {
				reject(parseError);
			}
		},
	);
	return promise;
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export interface AgyUsageProviderOptions {
	runUsage?: (signal?: AbortSignal) => Promise<unknown>;
	now?: () => number;
}

export function createAgyUsageProvider(options: AgyUsageProviderOptions = {}) {
	const runUsage = options.runUsage ?? runAgyUsage;
	const now = options.now ?? Date.now;

	return {
		id: PROVIDER_ID,

		supports(params: { provider: string }): boolean {
			return params.provider === PROVIDER_ID;
		},

		async fetchUsage(params: UsageFetchParams, _context: UsageFetchContext): Promise<UsageReportLike | null> {
			try {
				const payload = await runUsage(params.signal);
				const fetchedAt = now();
				const limits = parseUsageCliPayload(payload, fetchedAt, params.credential.accountId);
				if (limits.length === 0) return null;
				return {
					provider: PROVIDER_ID,
					fetchedAt,
					limits,
					metadata: { source: "agy usage", accountId: params.credential.accountId },
					raw: payload,
				};
			} catch {
				return null;
			}
		},
	};
}

export const agyUsageProvider = createAgyUsageProvider();
