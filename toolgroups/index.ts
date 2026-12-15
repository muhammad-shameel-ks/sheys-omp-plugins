/**
 * Tool groups for oh-my-pi: each run of tool calls between two pieces of
 * assistant text collapses into one summary row, Claude Code style:
 *
 *   • 11 commands · 6 thoughts · 4 reads · 2 tools  (⌃O to expand)
 *
 * Failures add a compact detail row naming the failed tool and its first error
 * line, so a collapsed group still shows what broke without expanding.
 *
 * Built on the public transcript presenter API (`pi.registerTranscriptPresenter`),
 * so omp itself handles redraws and scrollback replays. Request usage rows for
 * tool-calling steps are hidden with a guarded patch of the interactive
 * transcript presenter; grouping itself patches nothing.
 * The first call of a group draws the summary, the others draw nothing. While the
 * agent is still working, the newest call also shows as omp's own one-row summary
 * so live progress stays visible. A group of one call shows omp's one-row summary.
 * Ctrl+O expands every block to full, as without the plugin.
 *
 * Edits, writes, subagent tasks, questions and todo updates are never grouped:
 * they draw in full and end the group, so changes stay readable in the transcript.
 *
 * Presenters run only while the `extensionRenderers.transcriptPresenters`
 * setting is on (off by default); `/toolgroups on` turns it on.
 *
 * Ported to omp 19.3.0: a compact label is TspText, so the summary row is spans
 * (`{ t, s }`) the host draws with its own theme. 19.2.0 dropped pi-tui's root
 * exports (`shimmerText`, `shimmerEnabled`, `theme`) and `native/spans`, so this
 * plugin imports nothing from pi-tui: no shimmer, and request usage rows for
 * tool-calling steps are hidden with a guarded patch of the interactive
 * transcript presenter (set `OMP_TOOLGROUPS_STATS=all` to keep every request row).
 */
import {
	cfgExtensionTranscriptPresenters,
	type ExtensionAPI,
	type ExtensionContext,
	formatKeyHint,
	getKeybindings,
	settings,
} from "@oh-my-pi/pi-coding-agent";
import { InteractiveMode } from "@oh-my-pi/pi-coding-agent/modes/interactive-mode";

/** Tools that draw in full and end the group they follow. */
const UNGROUPED = new Set([
	"edit",
	"write",
	"ast_edit",
	"apply_patch",
	"task",
	"ask",
	"todo",
	"todo_write",
]);

type Category = "commands" | "reads" | "searches" | "tools";

/** Display order of the counts in the summary row; thoughts follow commands, as in Claude Code. */
const CATEGORY_OF: Record<string, Category> = {
	bash: "commands",
	eval: "commands",
	read: "reads",
	grep: "searches",
	glob: "searches",
	find: "searches",
	ast_grep: "searches",
	web_search: "searches",
	recall: "searches",
};

const NOUNS: Record<Category | "thoughts", [string, string]> = {
	commands: ["command", "commands"],
	thoughts: ["thought", "thoughts"],
	reads: ["read", "reads"],
	searches: ["search", "searches"],
	tools: ["tool", "tools"],
};

interface Failure {
	readonly name: string;
	readonly detail?: string;
}

interface Group {
	readonly ids: string[];
	readonly names: string[];
	thoughts: number;
}

interface ContentPart {
	readonly type: string;
	readonly id?: string;
	readonly name?: string;
	readonly text?: string;
}

interface MessageLike {
	readonly role: string;
	readonly content?: unknown;
	readonly toolCallId?: string;
	readonly toolName?: string;
	readonly timestamp?: number;
	readonly isError?: boolean;
	readonly display?: boolean;
}

function isGroupable(toolName: string): boolean {
	return !UNGROUPED.has(toolName);
}

function contentParts(message: MessageLike): readonly ContentPart[] {
	return Array.isArray(message.content) ? (message.content as ContentPart[]) : [];
}

type TranscriptBlockLike = object;

interface PresentHost {
	readonly shell: {
		readonly transcript: {
			remove(block: TranscriptBlockLike): void;
		};
	};
}

type PresentMethod = (this: PresentHost, factory: () => unknown, options?: unknown) => TranscriptBlockLike;

interface UsageInputsBlock {
	readonly timestamp?: unknown;
}

interface UsageHideState {
	patched: boolean;
	/** Timestamps of assistant messages that called tools; their usage rows are intermediate. */
	readonly hidden: Set<number>;
}

const USAGE_HIDE_KEY = Symbol.for("sheys-omp-plugins.toolgroups.usage-hide");
const usageHideGlobals = globalThis as typeof globalThis & { [USAGE_HIDE_KEY]?: UsageHideState };
const usageHideState: UsageHideState = (usageHideGlobals[USAGE_HIDE_KEY] ??= {
	patched: false,
	hidden: new Set<number>(),
});

/** The request timestamp usage-row blocks carry in their private inputs prop. */
function usageRowTimestamp(block: TranscriptBlockLike): number | undefined {
	for (const symbol of Object.getOwnPropertySymbols(block)) {
		if (symbol.description !== "transcript.usageInputs") continue;
		const inputs = (block as Record<symbol, unknown>)[symbol] as UsageInputsBlock | undefined;
		if (typeof inputs?.timestamp === "number") return inputs.timestamp;
	}
	return undefined;
}

/**
 * omp has no extension hook for usage rows, so tag them after the transcript appends
 * them: presentUsageRow stamps the block with its request props synchronously, then
 * this microtask removes the rows of tool-calling requests before the next frame.
 */
function installUsageHiding(state: UsageHideState): void {
	if (state.patched) return;
	const prototype = InteractiveMode.prototype as unknown as { present?: PresentMethod };
	const original = prototype.present;
	if (typeof original !== "function") return;
	prototype.present = function (factory, options) {
		const block = original.call(this, factory, options);
		if (typeof block === "object" && block !== null) {
			queueMicrotask(() => {
				try {
					const timestamp = usageRowTimestamp(block);
					if (timestamp !== undefined && state.hidden.has(timestamp)) {
						this.shell.transcript.remove(block);
					}
				} catch {
					// Display-only extra: a moved internal must never break the transcript.
				}
			});
		}
		return block;
	};
	state.patched = true;
}

/** First non-empty line of an error result, short enough for one collapsed row. */
function errorDetail(content: unknown): string | undefined {
	const texts =
		typeof content === "string"
			? [content]
			: Array.isArray(content)
				? content.flatMap(part => {
						if (!part || typeof part !== "object") return [];
						const { type, text } = part as { type?: unknown; text?: unknown };
						return type === "text" && typeof text === "string" ? [text] : [];
					})
				: [];
	for (const text of texts) {
		const line = text
			.split(/\r?\n/)
			.map(part => part.replace(/\x1b\[[0-9;]*m/g, "").replace(/\s+/g, " ").trim())
			.find(Boolean);
		if (!line) continue;
		return line.length > 110 ? `${line.slice(0, 109)}…` : line;
	}
	return undefined;
}

/**
 * Walks the conversation in order and assigns tool calls to groups. Assistant
 * messages are fed part by part, so a streaming message can be fed again as it
 * grows: parts already decided are skipped.
 */
class Grouper {
	readonly groupOf = new Map<string, Group>();
	readonly failed = new Map<string, Failure>();
	/** The group still taking calls; `undefined` once text or a full block ended it. */
	current: Group | undefined;
	/** Thoughts seen since the last group ended, before the next call opens one. */
	#pendingThoughts = 0;
	/** Parts of the streaming assistant message already decided. */
	#decided = 0;

	reset(): void {
		this.groupOf.clear();
		this.failed.clear();
		this.current = undefined;
		this.#pendingThoughts = 0;
		this.#decided = 0;
	}

	/**
	 * End the current group; returns the ids whose drawing may have changed: the
	 * summary row (its counts are final) and the newest call, which stops being
	 * the live one and folds into the summary.
	 */
	#close(): string[] {
		const group = this.current;
		this.current = undefined;
		this.#pendingThoughts = 0;
		return group === undefined ? [] : [group.ids[0]!, group.ids.at(-1)!];
	}

	/** Start of a new message: the part cursor belongs to one assistant message. */
	beginMessage(): void {
		this.#decided = 0;
	}

	/**
	 * Feed `message` (complete, or a streaming snapshot of the assistant message
	 * last begun). Returns the ids whose display may have changed.
	 */
	feed(message: MessageLike): string[] {
		switch (message.role) {
			case "assistant":
				return this.#feedAssistant(message);
			case "toolResult": {
				const id = message.toolCallId;
				if (id === undefined || !message.isError || this.failed.has(id)) return [];
				const group = this.groupOf.get(id);
				if (!group) return [];
				const name = message.toolName ?? group.names[group.ids.indexOf(id)] ?? "tool";
				this.failed.set(id, { name, detail: errorDetail(message.content) });
				return [group.ids[0]!];
			}
			case "custom":
			case "hookMessage":
				// A shown extension message is a block of its own; a hidden one draws nothing.
				return message.display !== false ? this.#close() : [];
			case "user":
			case "bashExecution":
			case "pythonExecution":
			case "compactionSummary":
			case "branchSummary":
				return this.#close();
			default:
				return [];
		}
	}

	#feedAssistant(message: MessageLike): string[] {
		const parts = contentParts(message);
		const changed: string[] = [];
		while (this.#decided < parts.length) {
			const part = parts[this.#decided]!;
			if (part.type === "text") {
				// Text is drawn between the calls, so it ends the group once it has words.
				// An empty text part may still fill in: decide it on a later snapshot.
				if ((part.text ?? "").trim() === "") {
					if (this.#decided === parts.length - 1) break;
				} else {
					changed.push(...this.#close());
				}
			} else if (part.type === "thinking" || part.type === "redactedThinking") {
				if (this.current) {
					this.current.thoughts++;
					changed.push(this.current.ids[0]!);
				} else {
					this.#pendingThoughts++;
				}
			} else if (part.type === "toolCall") {
				// The id arrives with the part's start; wait for it otherwise.
				if (!part.id) break;
				changed.push(...this.#addCall(part.id, part.name ?? ""));
			}
			this.#decided++;
		}
		return changed;
	}

	#addCall(id: string, name: string): string[] {
		if (this.groupOf.has(id)) return [];
		if (!isGroupable(name)) return this.#close();
		let group = this.current;
		const changed = [id];
		if (group) {
			// The previous newest call stops being the live one.
			changed.push(group.ids[0]!, group.ids.at(-1)!);
		} else {
			group = { ids: [], names: [], thoughts: this.#pendingThoughts };
			this.#pendingThoughts = 0;
			this.current = group;
		}
		group.ids.push(id);
		group.names.push(name);
		this.groupOf.set(id, group);
		return changed;
	}
}

/** A summary-row span: the host's `TspSpan` shape, `t` the text and `s` its style tokens. */
type Span = { t: string; s?: string };

function countSpans(count: number, [one, many]: [string, string]): Span[] {
	return [
		{ t: String(count), s: "strong" },
		{ t: ` ${count === 1 ? one : many}`, s: "muted" },
	];
}

/** The summary row: counts by kind, failures and the expand hint, in omp's own theme. */
function summaryLabel(group: Group, failures: readonly Failure[]): Span[] {
	const counts: Record<Category, number> = { commands: 0, reads: 0, searches: 0, tools: 0 };
	for (const name of group.names) counts[CATEGORY_OF[name] ?? "tools"]++;
	const pieces: Span[][] = [];
	if (counts.commands > 0) pieces.push(countSpans(counts.commands, NOUNS.commands));
	if (group.thoughts > 0) pieces.push(countSpans(group.thoughts, NOUNS.thoughts));
	for (const category of ["reads", "searches", "tools"] as const) {
		if (counts[category] > 0) pieces.push(countSpans(counts[category], NOUNS[category]));
	}
	const spans: Span[] = [];
	for (const piece of pieces) {
		if (spans.length > 0) spans.push({ t: " · ", s: "dim" });
		spans.push(...piece);
	}
	if (failures.length > 0) {
		if (spans.length > 0) spans.push({ t: " · ", s: "dim" });
		spans.push({ t: String(failures.length), s: "error strong" }, { t: " failed", s: "error" });
	}
	if (spans.length > 0) spans.push({ t: "  ", s: "dim" });
	const [key] = getKeybindings().keysFor("app.tools.expand");
	spans.push(
		{ t: "(", s: "dim" },
		{ t: formatKeyHint(key ?? "ctrl+o") || "ctrl+o", s: "muted" },
		{ t: " to expand)", s: "dim" },
	);
	return spans;
}

/** Compact failure rows under a collapsed summary: tool, then its first error line. */
function failureRows(failures: readonly Failure[]): Span[][] {
	const rows = failures.slice(0, 2).map((failure): Span[] => {
		const spans: Span[] = [{ t: failure.name, s: "toolTitle strong" }];
		spans.push({ t: " · ", s: "dim" }, { t: failure.detail ?? "failed", s: "error" });
		return spans;
	});
	const hidden = failures.length - rows.length;
	if (hidden > 0) rows.push([{ t: `+${hidden} more failed`, s: "error" }]);
	return rows;
}

export default function toolgroups(pi: ExtensionAPI): void {
	pi.setLabel("Tool groups");

	const grouper = new Grouper();
	let enabled = process.env.OMP_TOOLGROUPS !== "0";
	let agentRunning = false;
	let warnedSettingOff = false;
	const showAllStats = process.env.OMP_TOOLGROUPS_STATS === "all";
	if (!showAllStats) installUsageHiding(usageHideState);

	const hasToolCall = (message: MessageLike): boolean =>
		contentParts(message).some(part => part.type === "toolCall");

	const rememberIntermediateUsage = (message: MessageLike): void => {
		if (!enabled || showAllStats || message.role !== "assistant") return;
		if (typeof message.timestamp === "number" && hasToolCall(message)) {
			usageHideState.hidden.add(message.timestamp);
		}
	};

	const refresh = (ctx: ExtensionContext, ids: readonly string[]): void => {
		if (ids.length > 0) ctx.ui?.refreshTranscript?.([...new Set(ids)]);
	};

	const allIds = (): string[] => [...grouper.groupOf.keys()];

	/** Rebuild the groups from the active branch (resume, switch, rewind, branch). */
	const rebuild = (ctx: ExtensionContext): void => {
		grouper.reset();
		usageHideState.hidden.clear();
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type !== "message") continue;
			const message = entry.message as MessageLike;
			rememberIntermediateUsage(message);
			grouper.beginMessage();
			grouper.feed(message);
		}
		// A resumed session is idle: the last group takes no more calls until text or a user message ends it,
		// but it is not live, so its newest call stays folded.
		refresh(ctx, allIds());
	};

	/** Extension factories are rebound to subagent sessions; only the main transcript is grouped. */
	const isMain = (ctx: ExtensionContext): boolean => ctx.agent?.kind !== "sub";

	pi.registerTranscriptPresenter(block => {
		if (!enabled || block.type !== "toolCall") return undefined;
		const group = grouper.groupOf.get(block.id);
		if (!group) {
			// Not fed yet (the block can be drawn before our message handler runs): a groupable
			// call is either the newest of a live group or a group of one, both one row.
			return isGroupable(block.toolName) ? "compact" : undefined;
		}
		if (group.ids.length === 1) {
			if (!block.isError && !grouper.failed.has(block.id)) return "compact";
			const failure =
				grouper.failed.get(block.id) ??
				(block.isError ? { name: block.toolName, detail: errorDetail(block.result?.content) } : undefined);
			const failures = failure ? [failure] : [];
			return {
				compact: {
					label: summaryLabel(group, failures),
					...(failures.length > 0 ? { rows: failureRows(failures) } : {}),
				},
			};
		}
		if (block.id === group.ids[0]) {
			const failures = group.ids.flatMap(id => {
				const failure = grouper.failed.get(id);
				return failure ? [failure] : [];
			});
			return {
				compact: {
					label: summaryLabel(group, failures),
					...(failures.length > 0 ? { rows: failureRows(failures) } : {}),
				},
			};
		}
		const live = agentRunning && grouper.current === group;
		if (live && block.id === group.ids.at(-1)) return "compact";
		return "hidden";
	});

	pi.on("session_start", (_event, ctx) => {
		if (!isMain(ctx)) return;
		rebuild(ctx);
		if (enabled && !cfgExtensionTranscriptPresenters.get(settings) && !warnedSettingOff) {
			warnedSettingOff = true;
			ctx.ui?.notify?.(
				"Tool groups need extension transcript presenters: run /toolgroups on (or Settings → Tools → Extensions)",
				"info",
			);
		}
	});
	const onRebuild = (ctx: ExtensionContext): void => {
		if (isMain(ctx)) rebuild(ctx);
	};
	pi.on("session_switch", (_event, ctx) => onRebuild(ctx));
	pi.on("session_branch", (_event, ctx) => onRebuild(ctx));
	pi.on("session_tree", (_event, ctx) => onRebuild(ctx));
	pi.on("session_clear", (_event, ctx) => onRebuild(ctx));
	pi.on("session_compact", (_event, ctx) => onRebuild(ctx));

	pi.on("agent_start", (_event, ctx) => {
		if (!isMain(ctx)) return;
		agentRunning = true;
	});
	pi.on("agent_end", (_event, ctx) => {
		if (!isMain(ctx)) return;
		agentRunning = false;
		// The live group's newest call folds into the summary.
		const group = grouper.current;
		if (group) refresh(ctx, [group.ids[0]!, group.ids.at(-1)!]);
	});

	pi.on("message_start", (_event, ctx) => {
		if (isMain(ctx)) grouper.beginMessage();
	});
	pi.on("message_update", (event, ctx) => {
		if (!isMain(ctx)) return;
		const message = event.message as MessageLike;
		if (message.role !== "assistant") return;
		rememberIntermediateUsage(message);
		refresh(ctx, grouper.feed(message));
	});
	pi.on("message_end", (event, ctx) => {
		if (!isMain(ctx)) return;
		const message = event.message as MessageLike;
		rememberIntermediateUsage(message);
		refresh(ctx, grouper.feed(message));
	});

	pi.registerCommand("toolgroups", {
		description: "Collapse runs of tool calls into one summary row (on|off)",
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			enabled = arg === "on" ? true : arg === "off" ? false : !enabled;
			if (enabled && !cfgExtensionTranscriptPresenters.get(settings)) {
				// Turning the setting on redraws every block with the presenters.
				cfgExtensionTranscriptPresenters.set(settings, true);
				ctx.ui.notify("Tool groups on (enabled extension transcript presenters)", "info");
				return;
			}
			refresh(ctx, allIds());
			ctx.ui.notify(`Tool groups ${enabled ? "on" : "off"}`, "info");
		},
	});
}
