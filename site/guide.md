# Your first board

A board keeps your notes, files and decisions together. Each item is a card. You and your AI assistant can add, move and connect cards on the same canvas.

[Start with an assistant](#pick-an-assistant), [use Canvas on your own](#use-canvas-on-your-own) or [share a board](#share-a-board). If someone invited you, [join in Pi Roam](../docs/pi-roam.md#join-a-board) or [open a hosted board](../Readme.md#join-a-hosted-board).

On a hosted board, you control the view. Hold `Space` and drag to move around. Use **Zoom in** to read a few cards or **Fit all** to see the whole board.

## Map your recent work

If your assistant can read past chats, use them to see where you left off. If it can’t, or you’d rather use sample material, [try the cabin exercise](#plan-a-cabin).

Open an empty board only you can access. Tell your assistant the board name and project folder, or the board address if it’s hosted. Then ask:

> On my empty private board in PMX Canvas, map up to three recent projects from our past chats. Check the workspace, board ID and any thread binding before writing. If the destination is unclear, the board isn’t empty or you can’t read those chats, stop and ask me.
>
> Give each project a column. Show me the current status and next step for each one side by side. Check the latest reply in each thread so finished work doesn’t appear as a next step. Below each summary, write the decision in one sentence and connect it to the evidence. Link to threads and files I can open in a browser. Flag open questions or missing information instead of guessing.

Pick a decision you want to revisit. Click **Add to context** on the decision and its evidence. The blue pins show what you want your assistant to read. Pinning doesn’t send a request. In the same chat, ask:

> Read my pins on this board. What could change this decision? Add one way to check next to the evidence. If you can control the view, show the project summaries together again.

## Plan a cabin

Can you build a cabin by the lake for £50,000 and keep the old pine? You’ll use the photo and sketches from the [cabin demo](../#cabin). The demo has a prepared layout and replies. On your own board, your assistant arranges the cards and you make the decision.

Open an empty board. Tell your [connected assistant](#pick-an-assistant) which board to use, then send:

> Check the PMX Canvas workspace, board ID and any thread binding. If the board is unclear or isn’t empty, stop and ask me. Put the plot photo <https://pmxcanvas.com/plot.webp> on the left and the flat ground sketch <https://pmxcanvas.com/cabin.webp> beside it. Use the URLs directly as image cards. Below the photo add a note called Our wish list: room for four, a deck facing the lake and a £50,000 limit. Connect both cards to the sketch.

Look at the photo and the sketch. Where did the pine go?

1. Right-click an open area below the sketch and choose **New note**. If the editor doesn’t open, choose **Edit** and click inside the note. Type “Can we keep the old pine? Grandpa planted it.” Press `Esc`. Drag the title bar if the note covers another card.
2. Hover over the title bar and choose **More actions (⋯) → Rename…**. Enter **Anna’s note** and choose **Save**.
3. Choose **Add to context** on the photo, the wish list and Anna’s note. Once all three pins are blue, send this in your assistant’s chat:

> Read my three pins. Put the hillside sketch <https://pmxcanvas.com/pine.webp> beside the flat ground sketch, at the same size. Show what happens to the pine under each sketch. Place Anna’s note below the first sketch and connect it to the hillside sketch.

### Test one idea

Keeping the pine means building on the slope. Ask your assistant to check the cost with these sample prices:

> Leave room beside Anna’s note for our decision. Add an interactive calculator below that row. The cabin and deck cost £39,000. Foundations cost £2,000 on flat ground or £6,000 on the slope. Outside boards cost £7,000 in cedar or £4,000 in larch. Let me switch site and wood. Show the total and how far it’s over or under £50,000.

Choose the slope, then switch from cedar to larch. A custom calculator can reset when you reopen the board. To keep the reason for your choice next to the sketch, ask your assistant:

> Beside Anna’s note, add a note called Our decision. Link it to her note and the hillside sketch. Write: Build on the slope to keep Grandpa’s pine. With larch, the cabin costs £49,000 including £6,000 for foundations. Our limit is £50,000.

Want to see the rooms and finishes? Ask for two more cards:

> Add the floor plan <https://pmxcanvas.com/plan.webp> and timber samples <https://pmxcanvas.com/timber.webp> as image cards below the comparison. Point out the bedrooms and label the samples: cedar on the left, larch on the right. If you can control the view, show both sketches, Anna’s note and our decision together.

Choose **Fit all** to see the whole board. To rotate the model, open [the demo](../#cabin) and choose **Plan & 3D**. The drawings and prices are examples, not construction plans or quotes.

## Find your boards and continue in a new chat

Canvas saves cards, links and pins in your workspace. A new chat can pick up a decision even if it can’t read the old conversation.

For the cabin, leave only **Anna’s note**, **the hillside sketch** and **Our decision** pinned. Start a new chat, connect it to the same board and ask:

> Read my pins on the cabin board. Why did we choose the slope? If the foundations cost £2,000 more, can we still afford that design? Add the revised total next to the original.

The new total should be **£51,000**, or **£1,000 over budget**. Check the answer against your note. Pins guide your assistant; they don’t restrict its access. A cloud provider can see what its assistant reads.

From **Home**, search for a board, folder or card. Select a board and choose **Open board** to return, or **More → Move…** to put it in a folder. To connect two boards, right-click a blank spot on the canvas and choose **Link to board…**. The **Map** in Home shows the connections.

## Pick an assistant

PMX Canvas works with **any AI assistant that supports MCP** (Model Context Protocol), a standard for connecting assistants to tools.

### In a project

For an empty board, [copy the setup message](../#start) into your project chat. If you’ve tried the [cost demo](../#top), choose **Try with your AI** after the reply to take your estimate with you instead. Both messages link to the [PMX Canvas skill](https://github.com/pskoett/pmx-canvas/tree/main/skills/pmx-canvas): instructions your assistant can follow without a plugin.

An assistant’s link can open the last board you viewed. Check the board name in the top bar against the assistant’s reply. If the names differ, click the name, choose **All boards (Home)** and open the board your assistant named.

| Assistant | Where to start |
| --- | --- |
| [Amp](https://ampcode.com/) | Send the setup message in a browser thread. Canvas runs in your [orb](https://ampcode.com/docs/orbs). The optional [Amp plugin](../docs/amp-plugin.md#start-in-an-orb) adds commands to open Canvas and bind the thread to a board. |
| [Claude Code](https://code.claude.com/docs/en/quickstart) | Start `claude` in your project folder and send the setup message. |
| [Codex](../docs/codex.md) | Send the setup message in your project, or add Canvas under **Settings → MCP servers** in the [ChatGPT desktop app](https://learn.chatgpt.com/docs/app). |
| [GitHub Copilot](../docs/agent-plugin.md#github-copilot) | Send the setup message or install the plugin from [Awesome Copilot](https://awesome-copilot.github.com/plugin/pmx-canvas/) or [directly from GitHub using the CLI](../docs/agent-plugin.md#github-copilot). The plugin adds a side panel in the Copilot app. In VS Code or the CLI, open the board in your browser. |
| [Pi Roam](../docs/pi-roam.md) | Use the Pi Roam plugin to open a local board in your project or session. You can invite others to work on it with you. |

With your approval, your assistant can install PMX Canvas and, if needed, [Bun](https://bun.sh/docs/installation) 1.4.4 or newer to run it. If it can’t open the GitHub link in the message, [install the Canvas skill](../Readme.md#quick-start-local-canvas) first.

**Prefer a plugin?** The [PMX Canvas plugin](../docs/agent-plugin.md) works with clients that support Agent Plugins 1.0 and local MCP servers. Both this plugin and the Amp plugin need Bun and include the MCP connection. If your assistant can already edit a board, choose **Already connected** in the demo and skip setup.

You can also [add Canvas in your assistant’s MCP settings](../Readme.md#mcp-setup). For a local board, the assistant needs access to the computer running Canvas. For a hosted board, ask the owner for the MCP server URL and check that your assistant supports the host’s sign-in method.

### On a shared board

These steps are for a **personal Amp Box**. Ask for an invitation or [set up your own Box](../docs/personal-box.md#set-up-the-deployment). You don’t need to install Canvas locally. If your host runs their own server, ask them about connecting with a [writer token](../docs/hosting-reference.md#check-sign-in-separately-from-mcp) instead.

For the cabin exercise, ask the owner to open an empty board and share **that board** with **Can edit**. For a new guest, the owner can turn on **Allow agents** under **Link options**. If you need either permission, choose **Share → Request access** on the board.

Sign in to the board and choose **Connect agent**. To add another app, open **New task** or **Resume draft**, then choose **Sessions & setup**.

| Assistant | How to connect |
| --- | --- |
| Amp | Choose **Connect in Amp** and send the setup message. |
| ChatGPT | [Add the board’s MCP server](../docs/chatgpt.md#chatgpt-on-the-web) in **ChatGPT Plugins** on the web. Your plan and workspace permissions determine which tools you can use. |
| Claude | Choose **Connect in Claude** for the web or desktop app. |
| Claude Code | Choose **Copy setup command** and run it in your project’s terminal. |
| GitHub Copilot | Add the MCP URL in the Copilot app, or choose the VS Code or CLI instructions. |
| Pi Roam | Choose **Copy MCP URL**. In Pi, open **Settings → New → MCP server → Web address**, paste the URL and sign in. You don't need the local plugin. |

Check the account before you approve. The connection covers every board you can access on that Box, with your permissions on each. To tell your assistant which board to use, send the address of the open board. Keep invitation links private. [See the steps and requirements for each app](../docs/personal-box.md#connect-from-a-shared-board-link).

## Use Canvas on your own

You can write notes, add files and connect cards without AI. To start a local board:

1. Install [Bun](https://bun.sh/docs/installation) version 1.4.4 or newer. Bun runs Canvas on your computer.
2. Open a terminal, the app where you type commands. Run `bun add -g pmx-canvas` once while online. Follow any instructions Bun gives you about your `PATH`.
3. In the folder where you want to keep your boards, run `pmx-canvas`. Open the address shown in the terminal if your browser doesn’t open automatically. Leave the terminal open while you work.
4. From **Home**, choose **New board**, enter a name and choose **Create**. Choose **Start a note**. If the editor doesn’t open, choose **Edit** and click inside the note. Write down a question and press `Esc`. Right-click a blank spot to add another card.

Run `pmx-canvas` in the same folder to return. Local boards work offline without an account. Cloud assistants and embedded web pages may still need an internet connection. You can [connect an assistant later](../Readme.md#connect-your-local-agent).

## What else can a card hold?

- Gather your sources. Put photos, web pages, PDFs and spreadsheets next to your notes.
- Look for patterns. Compare quotes from two suppliers or chart a year of energy bills.
- Explain a choice. Link the option you picked to the evidence and the alternatives you considered.
- Decide together. [Add a poll](../docs/node-types.md#interactive-cards) beside the cabin sketches and keep the totals hidden until voting closes.
- Test an idea. Try a working prototype or [adjust a shared forecast](../docs/node-types.md#calculate-a-shared-result). Reopen the board to pick up with the same forecast values.

If you’re building an integration, the [technical card reference](../docs/node-types.md#overview) lists the formats and fields.

## Share a board

**Work together on a local board.** The [Pi Roam plugin](../docs/pi-roam.md) lets guests view, comment on or edit your original board in a browser while Canvas and Pi Roam run on your computer. Send a Pi Roam invitation. Keep the local Canvas address private because it has no sign-in.

**Send a copy.** Choose **Export**, review the contents, then choose **Export → Download**. Anyone can open or forward the HTML file. It won’t show later edits.

The preview lists full paths for linked files. The export uses filenames and leaves out file contents by default. Answers to interactive cards stay on the board. Check your notes and any files you include for private details before sending the copy.

**Keep a board online when your computer is off.** Use a hosted board with sign-in. On your own server, start with [Docker Compose](../docs/self-hosting.md) or [run Bun directly](../docs/self-hosting.md#plain-bun-host). You can also use [a personal Amp Box](../docs/personal-box.md#set-up-the-deployment). Hosting starts with an empty workspace and leaves your local boards on your computer.

1. If you’re the owner or an admin, open the board and choose **Share**. From **Home**, the default is **All boards**, including future ones.
2. Choose **Can view**, **Can comment** or **Can edit**, then **Copy invite link**. The regular board link doesn’t grant access.
3. Send the invite privately. The first person to accept it sees the whole board, including attachments and future edits. Each person chooses their own pins.

In an Amp orb, [sharing the portal](../docs/amp-plugin.md#collaboration-and-names) gives access to every board in that Canvas workspace.
