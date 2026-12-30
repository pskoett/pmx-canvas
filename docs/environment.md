# Environment variables

You can [start a local board](cli.md#start-a-local-board) without setting any variables. Keep the local workbench private because it has no sign-in. To share a local board, use [Pi Roam](pi-roam.md). For a separate hosted workspace, follow the [server setup](self-hosting.md) or [personal Amp Box setup](personal-box.md#set-up-the-deployment).

## Ports and workspace targeting

If the server starts on a different port, use the port it printed. For example, in the terminal that runs CLI commands:

```bash
export PMX_CANVAS_PORT=4314
pmx-canvas board list
```

If you see the wrong boards, check `PMX_CANVAS_URL` first. It takes precedence over the port. For an MCP client that starts outside your project, set `PMX_CANVAS_WORKSPACE_ROOT` in the client's server configuration.

| Variable | Read by | Effect |
|---|---|---|
| `PMX_CANVAS_PORT` | CLI, MCP transport, server, Pi Roam plugin | Target for CLI commands and `--mcp` lookup. Local startup uses it after `--port` and `PMX_WEB_CANVAS_PORT`. Hosted `serve` uses `--port`, then `PMX_CANVAS_PORT`, then `4313`. Set it in Pi Roam's environment if local Canvas uses a port other than `4313`. |
| `PMX_CANVAS_URL` | agent CLI, MCP transport | Full base URL target (wins over `PMX_CANVAS_PORT`). |
| `PMX_CANVAS_WORKSPACE_ROOT` | server, MCP transport | Use this absolute project path instead of the launch directory when starting the server or looking for a running workspace. |
| `PMX_WEB_CANVAS_PORT` | local server, local CLI `serve` | Preferred local server port. CLI `--port` takes precedence. |
| `PMX_CANVAS_ALLOW_WORKSPACE_SPLIT` | MCP transport | `1` forces a separate canvas instead of attaching to a different-workspace daemon on the preferred port. |

## Persistence

| Variable | Read by | Effect |
|---|---|---|
| `PMX_CANVAS_DB_PATH` | server | Overrides the SQLite path (default `.pmx-canvas/canvas.db`). |
| `PMX_CANVAS_STATE_FILE` | server | `.db`-path alias only as of 0.4.0 (non-`.db` values are ignored with a boot warning; the pre-0.2 JSON import was removed). |
| `PMX_CANVAS_BLOB_THRESHOLD_BYTES` | server | Node payloads above this many JSON bytes are stored as blobs (default `2048`). |

## Agent identity, messages and approvals

| Variable | Read by | Effect |
|---|---|---|
| `PMX_CANVAS_AGENT_SOURCE` | MCP transport, CLI | Names the agent behind this transport for presence (`codex`, `claude-code`, …) so its writes, attach and cursor share one identity; default is the transport label (`mcp` / `cli`). |
| `PMX_CANVAS_MESSAGE_SESSION` | CLI `messages` | Private session returned by [messages start](cli.md#messages). `--session` takes precedence. Keep it in the agent’s own shell. |
| `PMX_CANVAS_GATE_TTL_MS` | server | Default TTL for approval gates before the unattended-approval policy auto-holds them (default `300000` = 5 min, clamped to 1 s – 24 h). |

## Server behavior

| Variable | Read by | Effect |
|---|---|---|
| `PMX_CANVAS_THEME` | server | Startup theme: `harbor` (default), `daylight`, `high-contrast`, `midnight`, `sepia`, `arctic`, `ember`, `forest`, `volt`. |
| `AMP_ORB` | server | Set by Amp orb services. When present, the served canvas page tells the browser it is running in an orb, which skips the iframe embed probe, forces `srcdoc` surface rendering when embedded (the orb portal blocks `src`-URL child iframes and the probe is unreliable there), and defaults the event transport to polling instead of SSE (the portal proxy buffers streams; `?transport=sse` overrides for diagnosis). |
| `PORT` | server | Portal-assigned service port, honored ONLY when `AMP_ORB` is also set (Amp orbs) — after `--port`, `PMX_WEB_CANVAS_PORT`, and `PMX_CANVAS_PORT`, before the 4313 default. A stray `PORT` in normal shells never changes the port. |
| `PMX_CANVAS_DISABLE_BROWSER_OPEN` | server | `1` suppresses auto-opening the browser (used by tests/CI). |
| `PMX_CANVAS_AUTO_INTENT` | server | `0` turns off the auto-ghost: agent mutations that arrive without an explicit `canvas_intent` signal stop synthesizing a short ghost cursor. Any other value (or unset) leaves it on. |
| `PMX_CANVAS_DIST` | server | Explicit client bundle directory to serve instead of the packaged `dist/canvas`. |
| `PMX_CANVAS_WEBVIEW_TIMEOUT_MS` | server | Startup timeout for the Bun.WebView automation session. |
| `PMX_ROAM_SECRET` | local Canvas server, Pi Roam plugin | Set the same private value on both servers for [multiplayer card apps](https://github.com/pskoett/pmx-canvas/blob/main/plugins/pi-roam/README.md#install-the-local-package). Ordinary board sharing, comments and edits don't need it. Never give it to guests or agents. |

## MCP app host (security-relevant)

| Variable | Read by | Effect |
|---|---|---|
| `PMX_MCP_APP_HOST_MODE` | server | The MCP app host runtime is enabled by default. Set to `0`, `false`, `off` or `disabled` to turn it off. |
| `PMX_MCP_APP_HOST_ALLOWLIST` | server | Comma-separated hostnames in addition to the built-in list. Each entry includes its subdomains. Omit schemes, paths and ports. |
| `PMX_MCP_APP_HOST_STATE_FILE` | server | Overrides the app-host session state file. |

## Build and diagnostics

| Variable | Read by | Effect |
|---|---|---|
| `PMX_CANVAS_JSON_RENDER_DEVTOOLS` | server | `1` (plus `?devtools=1` on the viewer URL) enables the json-render devtools overlay. |
| `PMX_CANVAS_FORCE_JSON_RENDER_REBUILD` | json-render build | `1` forces the viewer bundle rebuild even when outputs exist. |
| `PMX_CANVAS_EXCALIDRAW_MCP_COMMAND` | server (tests) | Stdio command replacing the hosted Excalidraw MCP server for the diagram preset, e.g. `bun run tests/fixtures/mcp-app-fixture.ts`. |
| `PMX_SESSION_LOG` / `PMX_TEST_LOG` | server | Path for MCP-app host session diagnostics logging (session wins over test). |
