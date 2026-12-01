# sheys-omp-plugins

[![check](https://github.com/muhammad-shameel-ks/sheys-omp-plugins/actions/workflows/check.yml/badge.svg)](https://github.com/muhammad-shameel-ks/sheys-omp-plugins/actions/workflows/check.yml)

Personal [oh-my-pi](https://github.com/can1357/oh-my-pi) (omp) plugins.

## Install

```sh
omp plugin install github:muhammad-shameel-ks/sheys-omp-plugins
```

Update or remove:

```sh
omp plugin install github:muhammad-shameel-ks/sheys-omp-plugins --force
omp plugin uninstall sheys-omp-plugins
```

Working from a clone instead (edits apply on the next omp start):

```sh
git clone https://github.com/muhammad-shameel-ks/sheys-omp-plugins
omp plugin link ./sheys-omp-plugins
```

## Compatibility

Tested against omp 19.3.0.
These plugins use omp's public extension APIs only: the transcript presenter API, the extension
event stream and its settings handles. They import nothing from pi-tui, so an omp release that
moves pi-tui's internals cannot break them.

```sh
pnpm smoke
```

The smoke test loads the extension in a headless omp and fails if it no longer registers its command.
It catches broken host imports, which is how an omp update usually breaks these plugins.
It needs `omp` on `PATH`.

```sh
pnpm typecheck
```

Type checks the plugin against the published 19.3.0 host types.

```sh
pnpm check
```

Runs both checks in one go; that is the CI entry point.

## Fullscreen

Native since omp 19.3.0, which is why this package no longer ships a fullscreen extension: omp
draws the alternate screen itself, with the transcript scrolled inside it and the composer,
status line and widgets pinned to the bottom.

```yaml
tui.screen: fullscreen
```

Settings → Appearance → Display → Screen → Fullscreen does the same. PgUp/PgDn, Ctrl+Home/Ctrl+End
and the mouse wheel scroll the transcript, drag selects text (Shift+drag bypasses omp's own
selection), and the transcript is written to the terminal when omp exits.

## Tool groups

Claude Code style tool grouping: each run of tool calls between two pieces of assistant text
collapses into one summary row.

```
• 13 commands, 9 thoughts, 4 reads  (ctrl+o to expand)
```

| Action | Input |
|---|---|
| First-time setup | `/toolgroups on` (turns on omp's *Extension Transcript Presenters* setting, which is off by default) |
| Expand / collapse | Ctrl+O, omp's own transcript toggle |
| Toggle | `/toolgroups [on\|off]`; `OMP_TOOLGROUPS=0` starts with it off |

Notes:

- While the agent works, the newest call stays visible under the summary; it folds in when the run ends.
  A group of one call shows omp's own one-row summary.
- Edits, writes, subagent tasks, `ask` and todo updates are never grouped: they draw in full and end the group.
- The summary row is static. omp 19.2.0 removed pi-tui's shimmer helpers, so the counts no longer
  animate; the row is coloured by omp's own theme.
- Usage rows are omp's own (`display.showTokenUsage`); the plugin no longer hides the ones under
  tool calls, since that needed a pi-tui monkey-patch.
- Finished thoughts are counted but drawn by omp as usual (hide them with `hideThinkingBlock`).
- Built on omp's public transcript presenter API: no internals are patched, so an omp update that
  moves pi-tui's internals cannot break it.

## Gemini Agent (`agy-acp`)

> **Disabled by default, pending review.** Antigravity's Additional Terms §6 was rewritten on 2026-12-01, and Google's Antigravity DevRel (Rody Davis, @rodydavis, Staff DevRel at Google DeepMind) summarised the operational rules on 2026-12-01: *"Some important things to callout are required for using Antigravity in other tools: Should not modify the harness or binary · Only use ACP or headless CLI -p method · Cannot use internal APIs · Cannot use account pooling."* He added: *"I am happy to work with and review any tools that use the supported methods to make sure they are compliant and we can adjust things on our side if there are still false flags."*
>
> Against those four rules this extension now measures up:
>
> | Rule | This extension |
> |---|---|
> | Do not modify the harness or binary | Spawns unmodified `agy acp --stdio` |
> | Only ACP or headless `-p` | ACP for sessions, `agy -p /usage` for quota |
> | No internal APIs | The `/v1internal:*` quota calls and the userinfo endpoint were removed; nothing but the CLI is contacted |
> | No account pooling | One local sign-in, nothing shared |
>
> The one item still worth changing before enabling by default: the ACP client name defaults to `zed`, which impersonates another client to expose a wider model catalog. It is not one of the four rules, but it is the kind of thing that draws a false flag, and the review offer above is the way to settle it. It stays behind `OMP_AGY_ENABLE=1` until then.

T3-Code-style Gemini Agent (Antigravity CLI, `agy`) ACP provider for `omp` using your native `/login` and `/models` flows:

- Adds a `gemini-agent` entry (`Gemini Agent`) directly in `/login`.
- Exposes Gemini Agent models natively under `gemini-agent/...` in `/models` (discovered dynamically from `agy acp`).
- Spawns unmodified `agy acp --stdio` with `clientInfo.name = "zed"` (no `--agent bridge`,
  no `_meta.antigravity.systemPrompt.append`, and no loopback MCP tool hijacking).

Notes:

- Requires `agy` installed on `PATH` (or `OMP_AGY_ACP_BIN=/path/to/agy`).
- `/login` -> `gemini-agent` verifies any existing `agy` login or runs ACP authentication (`oauth-personal`,
  `oauth-business`, `gemini-api-key`, `agent-platform`).
- Optional environment variables:
  - `OMP_AGY_ACP_CLIENT`: override ACP `clientInfo.name` (defaults to `zed`, which exposes the full Gemini + Claude + GPT-OSS catalog).
  - `OMP_AGY_APPROVE`: permission policy (`ask`, `accept-edits`, or `auto`; defaults to `ask`).
  - `OMP_AGY_FORCE_FILE_STORAGE=1`: sets `AGY_ACP_FORCE_FILE_STORAGE=1` when spawning `agy`.
- `/usage` runs `agy -p /usage` and parses its tab-separated rows. No token is read, no Antigravity endpoint is called, and no Antigravity User-Agent is sent.

## License

MIT.

