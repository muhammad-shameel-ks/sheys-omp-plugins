/**
 * Quota for the Gemini Agent provider.
 *
 * Antigravity's Additional Terms §6 (rewritten 2026-12-01) permits "using the
 * Antigravity CLI in headless mode", and separately prohibits "using
 * entitlements or credentials (such as OAuth tokens) provided by the Antigravity
 * service directly within third-party software" and "repurposing the Antigravity
 * harness to act as a raw model proxy".
 *
 * So this reads `agy -p /usage` and nothing else: no keyring read, no token
 * file, no request to an Antigravity endpoint, and no Antigravity User-Agent.
 * The previous implementation did all four.
 */
import { execFile } from "node:child_process";

const PROVIDER_ID = "gemini-agent";
const AGY_TIMEOUT_MS = 30_000;
const AGY_BINARY = process.env.OMP_AGY_ACP_BIN?.trim() || "agy";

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

export interface UsageFetchParams {
	provider: string;
	credential?: unknown;
	baseUrl?: string;
	signal?: AbortSignal;
}

export interface UsageFetchContext {
	fetch?: unknown;
	logger?: unknown;
}

const WINDOW_DURATIONS: Record<string, number> = {
	weekly: 604_800_000,
	"5h": 18_000_000,
};

function windowFor(description: string): { id: string; label: string } | undefined {
	const d = description.toLowerCase();
	if (d.includes("weekly")) return { id: "weekly", label: "Weekly" };
	if (d.includes("five hour") || d.includes("five-hour") || d.includes("5 hour") || d.includes("5h")) {
		return { id: "5h", label: "5h" };
	}
	return undefined;
}

function statusFor(remainingFraction: number): UsageLimitLike["status"] {
	if (remainingFraction <= 0) return "exhausted";
	if (remainingFraction <= 0.2) return "warning";
	return "ok";
}

/**
 * Parses `agy -p /usage`, which prints one tab-separated row per bucket:
 *   Gemini Models \t Weekly Limit Remaining \t 100% \t 2026-12-08T09:30:56Z
 */
export function parseAgyUsageOutput(text: string): UsageLimitLike[] {
	const rows = new Map<string, UsageLimitLike>();
	for (const line of text.split(/\r?\n/)) {
		const cols = line.split("\t").map(c => c.trim());
		if (cols.length < 3) continue;
		const family = cols[0] ?? "";
		const window = windowFor(cols[1] ?? "");
		const percent = /^(\d+(?:\.\d+)?)\s*%$/.exec(cols[2] ?? "");
		if (!family || !window || !percent) continue;

		const remainingFraction = Math.min(1, Math.max(0, Number(percent[1]) / 100));
		const resetsAt = cols[3] ? Date.parse(cols[3]) : Number.NaN;
		const id = `${PROVIDER_ID}:${window.id}`;
		const candidate: UsageLimitLike = {
			id,
			label: window.label,
			scope: { provider: PROVIDER_ID, windowId: window.id },
			window: {
				id: window.id,
				label: window.label,
				...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
				...(WINDOW_DURATIONS[window.id] !== undefined ? { durationMs: WINDOW_DURATIONS[window.id] } : {}),
			},
			amount: {
				usedFraction: 1 - remainingFraction,
				remainingFraction,
				unit: "percent",
			},
			status: statusFor(remainingFraction),
		};

		// A plan can report the same window for several model families. Keep the
		// most-consumed reading: that is the one that runs out first.
		const existing = rows.get(id);
		if (existing && (existing.amount.remainingFraction ?? 1) <= remainingFraction) continue;
		rows.set(id, candidate);
	}
	return [...rows.values()];
}

function runUsageCli(): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(AGY_BINARY, ["-p", "/usage"], { timeout: AGY_TIMEOUT_MS, maxBuffer: 1 << 20 }, (error, stdout) => {
			if (error) reject(error);
			else resolve(stdout);
		});
	});
}

export interface AgyUsageProviderOptions {
	runUsage?: () => Promise<string>;
	now?: () => number;
}

export function createAgyUsageProvider(options: AgyUsageProviderOptions = {}) {
	const runUsage = options.runUsage ?? runUsageCli;
	const now = options.now ?? Date.now;

	return {
		id: PROVIDER_ID,

		supports(params: { provider: string }): boolean {
			return params.provider === PROVIDER_ID;
		},

		async fetchUsage(_params: UsageFetchParams, _context?: UsageFetchContext): Promise<UsageReportLike | null> {
			let text: string;
			try {
				text = await runUsage();
			} catch {
				// agy missing, logged out, or slow: report nothing rather than guess.
				return null;
			}
			const limits = parseAgyUsageOutput(text);
			if (limits.length === 0) return null;
			return {
				provider: PROVIDER_ID,
				fetchedAt: now(),
				limits,
				metadata: { source: "agy -p /usage" },
				raw: text,
			};
		},
	};
}

export const agyUsageProvider = createAgyUsageProvider();
