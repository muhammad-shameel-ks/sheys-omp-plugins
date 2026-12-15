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

Tested against omp 19.6.1.
These plugins use omp's public extension APIs: the transcript presenter API, the extension
event stream and its settings handles. Tool groups also applies one guarded patch to omp's
interactive transcript presenter to hide intermediate request usage rows; if that internal
moves, the patch no-ops and the rest of the plugin keeps working. They import nothing from
pi-tui.

```sh
pnpm smoke
```

The smoke test loads the extension in a headless omp and fails if it no longer registers its command.
It catches broken host imports, which is how an omp update usually breaks these plugins.
It needs `omp` on `PATH`.

```sh
pnpm typecheck
```

Type checks the plugin against the published 19.6.1 host types.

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
• 13 commands · 9 thoughts · 4 reads  (⌃O to expand)
```

Counts use omp's theme tokens (bold numbers, muted nouns, error colour for failures), and the expand
hint follows your configured expand key and platform key style. When a collapsed group contains
failures, it adds up to two compact detail rows naming the failed tool and its first error line
instead of hiding everything behind the expand key. A failed single call gets the same summary
treatment so its error stays visible while collapsed.

| Action | Input |
|---|---|
| First-time setup | `/toolgroups on` (turns on omp's *Extension Transcript Presenters* setting, which is off by default) |
| Expand / collapse | omp's expand-tools key (Ctrl+O by default) |
| Toggle | `/toolgroups [on\|off]`; `OMP_TOOLGROUPS=0` starts with it off |

Notes:

- While the agent works, the newest call stays visible under the summary; it folds in when the run ends.
  A successful group of one call shows omp's own one-row summary.
- Edits, writes, subagent tasks, `ask` and todo updates are never grouped: they draw in full and end the group.
- The summary row is static. omp 19.2.0 removed pi-tui's shimmer helpers, so the counts no longer
  animate; the row is coloured by omp's own theme.
- Request usage rows stay hidden under tool-calling steps and appear only under the final answer.
  Set `OMP_TOOLGROUPS_STATS=all` to keep a row under every request.
- Finished thoughts are counted but drawn by omp as usual (hide them with `hideThinkingBlock`).
- Tool grouping is built on omp's public transcript presenter API; only the optional usage-row
  hiding uses a guarded patch, so an omp update that moves that internal falls back to showing
  every usage row without breaking grouping.

## Google AI Ultra plan (native in omp)

OpenCode's official "Google AI Ultra plan" provider is a separate OAuth flow from Antigravity: it uses
PKCE + DPoP against Google's OAuth token endpoint and calls the Gemini Interactions API's
`interactions:createPerUserQuota` endpoint (`generativelanguage.googleapis.com/v1beta`). omp is also in
Google's official pilot list and ships the same integration natively as the `google-ai-ultra` provider
("Sign in with Google (AI Ultra)"), added in omp 19.4.10 and present in 19.6.1. Use `/login` and pick
**Sign in with Google (AI Ultra)**; no plugin from this repository is needed for it.

That pilot is **Google AI Ultra only** (personal `@gmail.com` subscriber or paying family manager), not
Google AI Pro. For Google AI Pro, use either your own `agy` Antigravity login through `agy-acp` below
(Antigravity supports Pro and Ultra on personal accounts) or a Gemini API key in omp's `google` provider.

The native `google-ai-ultra` provider and the Antigravity integration below are separate connections:
different OAuth grants and different quotas. Do not reuse Antigravity tokens in the native provider or
vice versa.

## Gemini Agent (`agy-acp`)

Wrapper around the unmodified Antigravity CLI (`agy`) over ACP, using your native `/login` and `/models` flows:

- Adds a `gemini-agent` entry (`Gemini Agent`) directly in `/login`.
- Exposes Gemini Agent models natively under `gemini-agent/...` in `/models` (discovered dynamically from `agy acp`).
- Spawns unmodified `agy acp --stdio` with `clientInfo.name = "omp"` (no `--agent bridge`,
  no `_meta.antigravity.systemPrompt.append`, and no loopback MCP tool hijacking).

Google's current Antigravity FAQ permits wrapping the unmodified Antigravity harness through supported
interfaces such as ACP; it still forbids using Antigravity entitlements or OAuth tokens directly inside
third-party software outside that runtime. This extension follows that boundary: inference goes through
`agy acp`, `/usage` runs the official `agy usage --json` command, and the plugin never reads or forwards
Antigravity OAuth tokens.

Notes:

- Requires `agy` installed on `PATH` (or `OMP_AGY_ACP_BIN=/path/to/agy`).
- `/login` -> `gemini-agent` verifies any existing `agy` login or runs ACP authentication (`oauth-personal`,
  `oauth-business`, `gemini-api-key`, `agent-platform`).
- Optional environment variables:
  - `OMP_AGY_ACP_CLIENT`: override ACP `clientInfo.name` (defaults to `omp`; another identifier may expose a different model catalog, but is not covered by Google's guidance).
  - `OMP_AGY_APPROVE`: permission policy (`ask`, `accept-edits`, or `auto`; defaults to `ask`).
  - `OMP_AGY_FORCE_FILE_STORAGE=1`: sets `AGY_ACP_FORCE_FILE_STORAGE=1` when spawning `agy`.
- `/usage` runs `agy usage --json` under `agy`'s own login and maps its weekly/5-hour buckets into omp's usage UI; the token stays with `agy`.

## License

MIT.

