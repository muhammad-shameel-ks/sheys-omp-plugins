/**
 * Tool groups for oh-my-pi: each run of tool calls between two pieces of
 * assistant text collapses into one summary row, Claude Code style:
 *
 *   • 11 commands, 6 thoughts, 4 reads, 2 tools  (ctrl+o to expand)
 *
 * Built on the public transcript presenter API (`pi.registerTranscriptPresenter`),
 * so omp itself handles redraws and scrollback replays; no internals are patched.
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
 * plugin imports nothing from pi-tui: no shimmer, and the usage-row patch, which
 * patched pi-tui internals, is gone.
 */
import {
	cfgExtensionTranscriptPresenters,
	type ExtensionAPI,
	type ExtensionContext,
	settings,
} from "@oh-my-pi/pi-coding-agent";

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

const NOUNS: Record<Category | "thoughts" | "failed", [string, string]> = {
	commands: ["command", "commands"],
	thoughts: ["thought", "thoughts"],
	reads: ["read", "reads"],
	searches: ["search", "searches"],
	tools: ["tool", "tools"],
	failed: ["failed", "failed"],
};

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
	readonly isError?: boolean;
	readonly display?: boolean;
}

function isGroupable(toolName: string): boolean {
	return !UNGROUPED.has(toolName);
}

function plural(count: number, [one, many]: [string, string]): string {
	return `${count} ${count === 1 ? one : many}`;
}

function contentParts(message: MessageLike): readonly ContentPart[] {
	return Array.isArray(message.content) ? (message.content as ContentPart[]) : [];
}

/**
 * Walks the conversation in order and assigns tool calls to groups. Assistant
 * messages are fed part by part, so a streaming message can be fed again as it
 * grows: parts already decided are skipped.
 */
class Grouper {
	readonly groupOf = new Map<string, Group>();
	readonly failed = new Set<string>();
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
				this.failed.add(id);
				const group = this.groupOf.get(id);
				return group ? [group.ids[0]!] : [];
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

/** The summary row: counts by kind, failures and the expand hint, in omp's own theme. */
function summaryLabel(group: Group, failed: ReadonlySet<string>): Span[] {
	const counts: Record<Category, number> = { commands: 0, reads: 0, searches: 0, tools: 0 };
	for (const name of group.names) counts[CATEGORY_OF[name] ?? "tools"]++;
	const pieces: string[] = [];
	if (counts.commands > 0) pieces.push(plural(counts.commands, NOUNS.commands));
	if (group.thoughts > 0) pieces.push(plural(group.thoughts, NOUNS.thoughts));
	for (const category of ["reads", "searches", "tools"] as const) {
		if (counts[category] > 0) pieces.push(plural(counts[category], NOUNS[category]));
	}
	const spans: Span[] = [{ t: pieces.join(", "), s: "muted" }];
	const failures = group.ids.filter(id => failed.has(id)).length;
	if (failures > 0) spans.push({ t: ", ", s: "muted" }, { t: plural(failures, NOUNS.failed), s: "error" });
	spans.push({ t: "  (ctrl+o to expand)", s: "dim" });
	return spans;
}

export default function toolgroups(pi: ExtensionAPI): void {
	pi.setLabel("Tool groups");

	const grouper = new Grouper();
	let enabled = process.env.OMP_TOOLGROUPS !== "0";
	let agentRunning = false;
	let warnedSettingOff = false;

	const refresh = (ctx: ExtensionContext, ids: readonly string[]): void => {
		if (ids.length > 0) ctx.ui?.refreshTranscript?.([...new Set(ids)]);
	};

	const allIds = (): string[] => [...grouper.groupOf.keys()];

	/** Rebuild the groups from the active branch (resume, switch, rewind, branch). */
	const rebuild = (ctx: ExtensionContext): void => {
		grouper.reset();
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type !== "message") continue;
			grouper.beginMessage();
			grouper.feed(entry.message as MessageLike);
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
		if (group.ids.length === 1) return "compact";
		if (block.id === group.ids[0]) {
			return { compact: { label: summaryLabel(group, grouper.failed) } };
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
		refresh(ctx, grouper.feed(message));
	});
	pi.on("message_end", (event, ctx) => {
		if (!isMain(ctx)) return;
		refresh(ctx, grouper.feed(event.message as MessageLike));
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

// WEBHOOK-LOOP TEST: this line cannot typecheck and must be removed.
const __webhookLoopTest: number = "definitely not a number";
