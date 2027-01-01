# <img src="docs/design/plugin-logo.png" width="48" height="48" align="absmiddle" alt=""> pmx-canvas

PMX Canvas is a shared board where you and your AI agents collect and present
the data and evidence behind your work. Curate that material into context for
your agent's next step, then bring the results back onto the board to review
and build on. You both add and edit material on the same board, in real time.

**[See a short demo](https://pmxcanvas.com/)**

## Collect evidence. Curate context. Move work forward.

Real work needs evidence: research, files, data, charts, diagrams, decisions.
When that's scattered across chats and files, you keep re-explaining the
background and your agent works from whatever it happens to see.

On a PMX board, you and your agent put that material in one place, side by
side. Then you curate it:

- **Pin cards and boards** to choose the material you want your agent to use.
- **Link conclusions to their sources**, so evidence stays connected.
- **See what the agent has read**, what changed since, and what it added or edited.

Ask your agent to put its findings back on the board as new material to
review, present, and build on. By default, your boards stay in your project
folder. You can link them across sessions, export an offline HTML copy, or
[set up hosted Canvas](docs/self-hosting.md) for people to work on a live board
together. Installing or upgrading local Canvas doesn't upload or sync your boards.

![Harbor: a lakeside cabin board connects site photos and sketches to a floor plan, 3D model, budget and build schedule.](docs/screenshots/workbench-live-dark.png)

*A cabin by the lake in Harbor, the dark theme.*

![Daylight: the same cabin board shows the timber options, the cladding vote and the decision to use larch.](docs/screenshots/workbench-live-light.png)

*The same cabin project in Daylight, the light theme. Both screenshots show
the working app with fictional content and data.*

[![See the PMX Canvas demo: two agents turn a photo and a wish list into a connected cabin plan, budget and schedule.](docs/screenshots/cabin-walkthrough.gif)](https://pmxcanvas.com/)

## A moldable canvas

Put notes, files, web pages, images, charts, code diffs, and diagrams side by
side on an infinite canvas. Ask your agent to build a dashboard, comparison,
or interactive view on the board as you work. You can open a rich view in its
own tab when you need more space.

- **Organize your work.** Move and group cards, draw annotations, and connect
  ideas with labeled links. Use folders, search, and the board map to find
  earlier work.
- **Work with agents.** Ask one or several agents to add material, track
  tasks, and update the board. Review their changes and send instructions
  from the canvas when your agent connection supports it.
- **Keep knowledge useful.** Link conclusions to evidence, set review dates,
  and see which dependent cards need checking when a source changes.
- **Save and share.** Use undo, snapshots, and backups. Present a board as a
  tour or export it as a self-contained HTML file.

## Quick start: local Canvas

Start Canvas in the project folder where you want to keep your boards. You'll
need internet access to install it. After installation, you can open and edit
local boards offline, without an account or a hosted server. Cloud agents and
embedded web content may still need a connection.

### With your agent (recommended)

Install [Node.js](https://nodejs.org/) (LTS), which includes npm and `npx`.
Then install the PMX Canvas skill and choose your agent if prompted:

```bash
npx skills add pskoett/pmx-canvas/skills/pmx-canvas
```

Then ask your agent:

> Use the pmx-canvas skill to install and set up PMX Canvas for this project.
> Start the canvas, check that you can connect to it, and give me the link to open it.

The skill gives your agent instructions for installing PMX Canvas, connecting
to it, and working on boards. It doesn't install the app by itself; your agent
walks you through setup and any permissions it needs. No repository clone is needed.

### Run it yourself

With [Bun](https://bun.sh) 1.4.4 or newer installed, install Canvas once while online:

```sh
bun add -g pmx-canvas
```

If Bun asks you to add its global bin directory to your `PATH`, follow that
instruction. From your project folder, start the installed app:

```sh
pmx-canvas
```

Open the local address printed in the terminal if your browser doesn't open
automatically. To return to your boards, run `pmx-canvas` from the same folder.
You don't need to run the install command again.

## Connect your local agent

If your agent handled setup with the skill above, you're ready to make your
first board. Otherwise, install a plugin or configure MCP, the protocol agents
use to call Canvas tools. You only need one of the two for a given agent.

### Plugins

All three plugins require Bun 1.4.4 or newer.

- [PMX Canvas](docs/agent-plugin.md) works in GitHub Copilot and other clients
  that support Agent Plugins 1.0 and local MCP over stdio. It downloads Canvas
  on first use.
- [Amp](docs/amp-plugin.md) lets you bind a thread to a board. Copy the plugin
  from the `pmx-canvas` npm package into your project.
- [Pi Roam](docs/pi-roam.md#install-the-plugin) lets you share a local board
  with others. Build it from source. Only the board owner needs the plugin.

**GitHub Copilot example:** Install from [Awesome Copilot](https://awesome-copilot.github.com/plugin/pmx-canvas/)
in the Copilot app or VS Code, or run this in the Copilot CLI:

```bash
copilot plugin install pmx-canvas@awesome-copilot
```

Enable the plugin, start a new project session and ask Copilot to connect
PMX Canvas. In the Copilot app, open **PMX Canvas** in the side panel.
In VS Code or the CLI, ask for the board link.

For [Codex](docs/codex.md#connect-pmx-canvas) and other clients without a
PMX Canvas plugin, [configure MCP directly](#mcp-setup).

### MCP setup

Without a plugin, add a server to your agent's MCP settings with command
`bunx` and arguments `pmx-canvas`, `--mcp`. Clients that use an `mcpServers`
configuration accept:

```json
{
  "mcpServers": {
    "canvas": {
      "command": "bunx",
      "args": ["pmx-canvas", "--mcp"]
    }
  }
}
```

Start your agent in the same project folder as the canvas, then enable or
approve the connection in your agent app. The MCP server can also start the
canvas on its first tool call.

Settings differ by app. Follow the [setup guide](skills/pmx-canvas/references/installing-pmx-canvas.md)
for your client, including [Amp and orbs](skills/pmx-canvas/references/installing-pmx-canvas.md#amp-connect-the-agent-separately-from-the-portal).

## Make your first local board

Ask your connected agent:

> Create a PMX Canvas board with an overview of the recent projects and
> threads we've been working on together. Group related work, summarize the
> decisions and open questions, and link back to the threads and files you
> can access. Show what's in progress and what we could pick up next. Tell
> me if you're missing context rather than guessing.

Open the board, move related cards together, and pin the ones you want the
agent to use. Then ask it to read the pinned cards and help you continue the work.
You can also add notes and files yourself. Press `?` on the board for keyboard
shortcuts.

Local Canvas saves boards in `.pmx-canvas/canvas.db` in your project folder.
Autosave isn't a backup; use the [backup commands](docs/cli.md#backup-and-restore)
to keep a separate copy. To share a copy someone can read offline, export a
board as self-contained HTML. Later edits won't change that copy.

The local workbench has no multi-user accounts. Content you ask an agent to
read goes through that agent's tools and model provider.

## Self-host Canvas for live sharing

Follow the [Bun or Docker self-hosting guide](docs/self-hosting.md) to run Canvas
on your own domain with HTTPS, persistent storage, and browser sign-in. Use the
guide's source-build path for now. **Do not expose npm `pmx-canvas@0.14.1` as a
hosted server:** it accepts the hosted command but serves the local workbench
without sign-in. Before exposing a host, [check that a signed-out visit requires
sign-in](docs/self-hosting.md#3-start-privately-and-verify-sign-in). A successful
health check alone doesn't establish that.

You can also deploy Canvas on a [personal Amp Box](docs/personal-box.md#set-up-the-deployment).
A new Box starts empty. Neither hosting option automatically moves your local boards.

### Join a hosted board

If someone invited you, open the invitation in your browser. You don't need a
local install. A host can offer Amp, GitHub, both together, or a custom OpenID
Connect provider on its own. A new invite issued with both Amp and GitHub enabled
works once with either account. Older single-provider invites require the original
provider. Matching email addresses don't link accounts.

Bookmark the **board URL** after accepting. To return, open that URL with the
same provider and account. Your used invite link also takes you back while your
access remains valid. For anyone else, or with your other sign-in account, it is refused.

On a personal Amp Box, the owner can open **Share** on a board, choose **Can view**,
**Can comment**, or **Can edit**, then choose **Copy invite link**. Send it privately:
the first other person to claim it gets that role on the whole board, including
attachments and future edits. Sharing from Home covers all boards, including
future ones. Sending an ordinary board URL grants no access.

### Connect an agent to a hosted board

Browser sign-in doesn't authorize an agent. On a Box, agent access is off by
default for new invitees. Once the owner allows agents for your account, choose
**Connect agent** and select your client. Before choosing **Allow access**, check
the requesting client, your Canvas account, and its provider. Consent covers every
board you can access, within your current role on each. If the account is wrong,
choose **Decline** and sign in with the right account. Revoke an existing connection
from your account menu, under **Your access → Connections**. See [Box client setup](docs/personal-box.md#connect-from-a-shared-board-link).

On plain Bun or Docker hosts, agents use separate Canvas writer tokens. Before
approving a connection, match the code on the approval page to the one your agent
shows and review the listed board permissions.

## Documentation and development

- [Setup guide](skills/pmx-canvas/references/installing-pmx-canvas.md) and [plugin guide](docs/agent-plugin.md)
- [Cards and views](docs/node-types.md)
- [CLI](docs/cli.md), [MCP](docs/mcp.md), [HTTP API](docs/http-api.md), and [Bun SDK](docs/sdk.md)
- [Environment settings](docs/environment.md) and [changelog](CHANGELOG.md)

To run from source:

```bash
git clone https://github.com/pskoett/pmx-canvas.git
cd pmx-canvas
bun install
bun run build
bun run dev
```

See [AGENTS.md](https://github.com/pskoett/pmx-canvas/blob/main/AGENTS.md) for contributor guidance. Report bugs or suggest
features in [GitHub issues](https://github.com/pskoett/pmx-canvas/issues), or
use **Bug and feedback** in the canvas toolbar.

[MIT license](LICENSE).
