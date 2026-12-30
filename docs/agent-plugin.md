# PMX Canvas plugin

This optional plugin connects your assistant to a local board. You can pin a file, ask your assistant
to read it and see the result on the same canvas. In the [GitHub Copilot app](#github-copilot),
you can also open the board in a side panel.

The [plugins/pmx-canvas](https://github.com/pskoett/pmx-canvas/tree/main/plugins/pmx-canvas)
package works with clients that support [Agent Plugins 1.0](https://agent-plugins.org/) and
local MCP servers over standard input and output (stdio). Install [Bun](https://bun.sh/docs/installation)
1.4.4 or newer where your assistant runs. The plugin includes the MCP connection and downloads
its own version of Canvas the first time you connect.

## Install

If your assistant already connected to Canvas using the skill, you can skip plugin setup.
Use one connection per assistant.

Use your client's plugin installer and select the `plugins/pmx-canvas` directory from the
package. Each client has its own install steps. In [Amp](amp-plugin.md#start-in-an-orb),
use the separate Amp plugin. To share a local board with other people in Pi Roam, use
the [Pi Roam plugin](pi-roam.md). If your client only supports MCP, [configure MCP directly](../Readme.md#mcp-setup).

Open your project in a new session and ask your assistant to connect PMX Canvas to that
folder and return the board link. Check the folder before adding files. Open the link in
your browser, pin a note and ask the assistant to read it back.

## GitHub Copilot

For a local board, install [Bun](https://bun.sh/docs/installation) 1.4.4 or newer where Copilot runs.
If someone invited you to a board on an Amp Box, [connect to that board](personal-box.md#connect-from-a-shared-board-link) instead.

For the **Copilot app** or **VS Code**, open [PMX Canvas on the Awesome Copilot marketplace](https://awesome-copilot.github.com/plugin/pmx-canvas/)
and choose **Install** or **Install in VS Code**.

In the **Copilot CLI**, choose one command. Install from **Awesome Copilot**:

```bash
copilot plugin install pmx-canvas@awesome-copilot
```

Or install **directly from GitHub**:

```bash
copilot plugin install pskoett/pmx-canvas:plugins/pmx-canvas
```

Copilot CLI may [warn about direct installs](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/plugins-finding-installing#install-plugins)
even after a successful install. Run `copilot plugin list` to check for `pmx-canvas` before trying again.

Enable the plugin and start a new project session. Ask Copilot to connect PMX Canvas to
the project. In the **Copilot app**, open **PMX Canvas** in the side panel. In VS Code or
the CLI, ask Copilot for the board link and open it in your browser.

If the CLI doesn't recognise `awesome-copilot`, run `copilot plugin marketplace add github/awesome-copilot`
once and retry the install. If your organisation only allows certain marketplaces, use one it approves.

### Local testing and troubleshooting

To try a local copy without changing your installed plugins, run:

```bash
copilot --plugin-dir /absolute/path/to/pmx-canvas/plugins/pmx-canvas
```

If Copilot lists the new version after an update but starts an older runtime, check `version`
in the installed plugin's `plugin.json`, `runtime.json` (MCP), and
`com.github.copilot/extensions/pmx-canvas/runtime.json` (native panel). All three should match
the intended release. To compare without changing the install, start a fresh Copilot process
with `--plugin-dir` pointing to `plugins/pmx-canvas` inside the matching npm package.

The agent calls `canvas_connect_workspace` with the project's absolute directory before using
board tools. Do not separately install its project adapter or configure a second PMX MCP server.
An existing project adapter can coexist with the plugin canvas. If both declare `pmx-canvas`,
select the provider explicitly when opening: `plugin:pmx-canvas:pmx-canvas` for this plugin,
or `project:pmx-canvas` for the project extension. An unqualified open can be ambiguous.

## Connect the workspace

Agent Plugins launches MCP processes from the **plugin installation directory**, not the active
project. Installing or initializing this plugin therefore does not create a board or start a
daemon. Before any board operation, the agent calls:

```json
{
  "name": "canvas_connect_workspace",
  "arguments": { "workspaceRoot": "/absolute/path/to/project" }
}
```

The result contains `serverUrl` and `workbenchUrl`. Other harnesses can open `workbenchUrl`
in a browser. Copilot's native panel resolves the same workspace server.

Board tools are advertised from a generated catalog so clients with a fixed initial tool list
can discover them, but refuse execution until connected. Relative roots and the plugin
installation directory are rejected. A connected MCP session cannot silently switch projects;
start a new session for a different workspace.

Clients advertising exactly one standard MCP file root can connect automatically. An explicit
absolute `PMX_CANVAS_WORKSPACE_ROOT` in the MCP process environment also permits auto-connection.
Neither `process.cwd()` nor an inherited `PWD` is used to guess the project.

## Runtime and workspace ownership

The host must be able to launch [Bun](https://bun.sh/). The MCP launcher reuses that executable
even if the host removes `PATH` from the plugin environment. Native hosts running Node still
need Bun on `PATH`. No global `pmx-canvas` install is required. The first workspace connection downloads the exact package
version in `runtime.json` using `bun x --bun pmx-canvas@<version>`; it therefore needs npm
access unless that version is already cached.

Both the native canvas and the MCP launcher use the same resolver. It discovers the
workspace's daemon port from `.pmx-canvas/daemon-<port>.pid` filenames, checks `/health`
ownership, and serializes concurrent startup with `.pmx-canvas/plugin-start.lock`.
The MCP subprocess receives the selected `PMX_CANVAS_URL` and an absolute workspace root.
A foreign server on the preferred port is never treated as this project's server. Each forwarded
MCP request rechecks ownership; a server replaced by another workspace is refused.

The adapter uses the session's **working directory**, not Copilot's session-state
`workspacePath` or the plugin installation directory. Boards remain in the project's
`.pmx-canvas/canvas.db`.

Copilot's native adapter labels its HTTP operations as `copilot`, including AX writes.
To use that same writer identity over MCP, configure the host's MCP process with
`PMX_CANVAS_AGENT_SOURCE=copilot`; the portable launcher forwards it to the runtime.
It does not assume every plugin client is Copilot. Give independent clients their own
source label, or use an explicit `agentId` on their operations, to keep them distinct.

The daemon belongs to the workspace and stays running when one client closes, so closing
the native panel cannot break another MCP client. Stop it explicitly from the project:

```bash
bun x --bun pmx-canvas@<version> serve stop --port=<port>
```

Use the exact version from `runtime.json` and the port from the panel's `status` action.
`PMX_CANVAS_PORT` selects a preferred port; `PMX_CANVAS_URL` targets an existing server.
An explicit URL that fails ownership checks is reported rather than silently replaced.

## Context and steering delivery

The Copilot adapter reads AX context and marks steering delivery with the same `copilot`
consumer identity. Its next context excludes instructions and pickups already delivered to
Copilot. A different consumer can still see them pending; that is not a failed Copilot receipt.
The delivery mark records handoff to the host, not proof that the requested action succeeded.
This is separate from the Amp plugin's explicit context receipt and action acknowledgment.

## MCP transport limits

The portable `start-mcp.mjs` wrapper forwards tool results and resource list/read calls, but not progress notifications or resource subscriptions. It does not advertise `resources.subscribe`; subscription requests return `-32601`. Use explicit reads to refresh state, and use a direct `pmx-canvas --mcp` connection if these streaming features are required. Neither successful initialization nor successful mutations establish host progress/subscription support.

Direct connections can also expose an upstream TypeScript MCP SDK callback limitation even when every progress frame arrives. See [progress and subscriptions](mcp.md#cancellation-and-progress-010) for the distinction between wire delivery and SDK callbacks.

## Package maintenance

The plugin's adapter copies are generated from `.github/extensions/pmx-canvas/`:

```bash
bun run build:plugin
bun test tests/unit/agent-plugin.test.js tests/unit/agent-plugin-mcp.test.ts tests/unit/copilot-runtime.test.js
```

When `package.json` changes version, the build snapshots the release's MCP `tools/list` and
updates the runtime pin. Builds between releases keep that snapshot so clients that cache
the first tool list see the pinned npm schemas, not unreleased source changes. The build
bundles the MCP bootstrap and copies the canonical adapter and shared resolver. No plugin code
imports files outside the installed package. `bun run build` also regenerates the plugin,
and drift tests byte-compare the distributed files against their canonical sources.

The portable root contains `plugin.json`, `mcp.json`, `start-mcp.mjs`, `tools.json`, `runtime.mjs`,
`runtime.json`, and license notices for the bundled dependencies. Copilot auto-discovers the native adapter at
`com.github.copilot/extensions/pmx-canvas/extension.mjs`.

The plugin logo is copied from `docs/design/plugin-logo.png` to `assets/preview.png` on each
plugin build. It is a 512 × 512 export of the PMX Focus Field brand mark, not a canvas screenshot.
The marketplace requires that image path; the manifest's `extensions.com.github.copilot.logo`
points to it. The editable source and regeneration command are in [the design guide](https://github.com/pskoett/pmx-canvas/blob/main/docs/design.md#plugin-logo).

The Awesome Copilot listing pins a specific release. Publishing a new npm version does not
update the [marketplace catalog](https://github.com/github/awesome-copilot/blob/main/.github/plugin/marketplace.json).
