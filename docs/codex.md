# Use PMX Canvas with Codex

Codex is the coding view in the ChatGPT desktop app. Connect PMX Canvas to it, and Codex can add to your board while you watch and rearrange it in Codex's browser.

## Before you start

You need the ChatGPT desktop app, a project folder on your computer, and [Bun](https://bun.sh/docs/installation) 1.4.4 or newer.

Run this once in a terminal. It downloads PMX Canvas, so Codex doesn't have to wait for the download when it first connects:

```bash
bunx pmx-canvas@0.15.0 --version
```

It should print `0.15.0`.

## Connect PMX Canvas

1. In the ChatGPT desktop app, open **Settings → MCP servers** and select **Add server**.
2. Name it `canvas` and choose **STDIO**.
3. Enter `bunx` as the command, with two arguments: `pmx-canvas@0.15.0` and `--mcp`.
4. Add these environment variables, using the full path to your own project:

   | Name | Value |
   | --- | --- |
   | `PMX_CANVAS_WORKSPACE_ROOT` | `/absolute/path/to/project` |
   | `PMX_CANVAS_PORT` | `14313` |
   | `PMX_CANVAS_AGENT_SOURCE` | `codex` |

5. Save the server, then select **Restart**.

Your boards are stored in that project folder, under `.pmx-canvas`. For another project, change the path and choose a different port.

### Or edit the config file

Codex CLI uses the same settings. Add this to `~/.codex/config.toml`:

```toml
[mcp_servers.canvas]
command = "bunx"
args = ["pmx-canvas@0.15.0", "--mcp"]

[mcp_servers.canvas.env]
PMX_CANVAS_WORKSPACE_ROOT = "/absolute/path/to/project"
PMX_CANVAS_PORT = "14313"
PMX_CANVAS_AGENT_SOURCE = "codex"
```

## Open your first board

Start a new Codex chat in your project and ask:

> Use PMX Canvas to add a card that summarizes this project. Then open the canvas in your browser and give me the link.

The board opens beside the chat. Pin the cards you want Codex to work from, then ask:

> Read my pinned cards and suggest what to do next.

Codex sees changes on the board when it reads it. Pinning or moving a card doesn't start a reply, so send a message when you want Codex to act.

## If it doesn't connect

- **No canvas tools:** type `/mcp` in the chat to see connected servers. If `canvas` is missing, restart the server in Settings and start a new chat.
- **`bunx` not found:** enter the full path to `bunx` as the command. Run `which bunx` on macOS or Linux to find it.
- **Wrong or empty board:** check the project path. If port 14313 was busy, PMX Canvas may have used another one, so open the link Codex gives you.

## Using ChatGPT instead?

These steps are for Codex on your computer. ChatGPT on the web can't connect to a local board this way, and PMX Canvas has no public plugin in the ChatGPT directory.
