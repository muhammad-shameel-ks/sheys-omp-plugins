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
The plugin uses omp's public extension APIs only: the transcript presenter API, the extension
event stream and its settings handles. It imports nothing from pi-tui, so an omp release that
moves pi-tui's internals cannot break it.

```sh
pnpm smoke
```

The smoke test loads the extension in a headless omp and fails if it no longer registers its command.
It catches broken host imports, which is how an omp update usually breaks the plugin.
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

## Gemini Agent (`agy-acp`) — removed

omp 18.20.2 added the native `antigravity-cli` provider: it downloads and updates `agy`
itself, signs in with Google, and serves the Gemini, Claude and GPT-OSS models an Antigravity
account offers, with native thinking levels, retained conversations across tool steps and host
tool execution. 19.4.10 added the native `google-ai-ultra` plan provider as well. This package's
`gemini-agent` provider duplicated the ACP route, so it is gone; use `/login antigravity-cli`
(or `/login google-ai-ultra`) instead.

The `/usage` quota card went with it: it read `agy`'s saved OAuth token directly, which is the
credential-proxying practice Google's Additional Terms §6 names as a breach. Nothing here
re-implements it.

## License

MIT.

