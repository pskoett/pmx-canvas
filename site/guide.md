# Your first board

A board is a canvas where you arrange notes, files and photos side by side. Each item is a card you can move and connect to other cards. You can work on your own or edit the same board with an AI assistant in real time.

## Open a board

- [Start with an assistant](#pick-an-assistant). Connect Canvas to your AI assistant, then ask it to create a board for your project and give you its name and link.
- [Start on your own](#use-canvas-on-your-own). Run Canvas on your computer. From **Home**, choose **New board**, enter a name and choose **Create**.
- [Join a shared board](../Readme.md#join-a-hosted-board). Open your invitation link in a browser, sign in and bookmark the board. You don’t need to install Canvas.
- Reopen a saved board. From **Home**, select your board and choose **Open board**. If you’re on another board, click the PMX Canvas logo to return to Home.

An assistant’s link can open the last board you viewed. Before you edit, check the board name in the top bar against the assistant’s reply. If the names differ, click the name in the top bar, choose **All boards (Home)** and open the board your assistant named.

Want to try a demo first? [Estimate the cost of a cabin](../#top) or [compare two cabin designs](../#cabin). You don’t need an account or an assistant. Each visitor gets a separate demo with prepared replies. No message leaves the page.

Choose **Pin budget** in the first demo or **Pin Anna’s note** in the full project, then **Send prompt**. After the reply, choose **Try with your AI**. The guide turns your estimate into a message for your own assistant. You’ll make two cards on a separate board, change the budget there and ask your assistant to check the numbers. Nothing connects automatically.

## Add your first cards

You’re planning a team dinner for 20 people. Which venue fits your £1,000 budget?

1. On an empty board, choose **Start a note**. Type “Team dinner: 20 people, £1,000 budget.” Press `Esc` to return to the board.
2. Right-click an empty spot and choose **New note**. Type “Venue A: £45 per person plus £150 for the room.” Press `Esc`.
3. Make one more note: “Venue B: £50 per person including the room.” Press `Esc`, then drag the cards by their title bars to put them side by side.

Venue A looks cheaper per person, but the room fee brings the total to £1,050. Venue B costs exactly £1,000.

If you’ve connected an assistant, click the pin icon (**Add to context**) on each card. The blue pins mark what you want it to read. Pinning doesn’t send a request. In your assistant’s chat, ask:

> Read my three pinned cards. Add a table beside the quotes showing each venue’s total cost, including room fees. Which venue fits my budget?

## Pick an assistant

PMX Canvas works with **any AI assistant that supports MCP** (Model Context Protocol), a standard for connecting assistants to tools.

### In a project

To keep your estimate, send the message from **Try with your AI**. For a blank board, [copy the setup message](../#start). Both link to the [PMX Canvas skill](https://github.com/pskoett/pmx-canvas/tree/main/skills/pmx-canvas): instructions your assistant can follow without a plugin.

| Assistant | Where to start |
| --- | --- |
| [Amp](https://ampcode.com/) | Send the setup message in a browser thread. Canvas runs in your [orb](https://ampcode.com/docs/orbs). The optional [Amp plugin](../docs/amp-plugin.md#start-in-an-orb) adds commands to open Canvas and bind the thread to a board. |
| [Claude Code](https://code.claude.com/docs/en/quickstart) | Start `claude` in your project folder and send the setup message. |
| [Codex](../docs/codex.md) | Send the setup message in your project, or add Canvas under **Settings → MCP servers** in the [ChatGPT desktop app](https://learn.chatgpt.com/docs/app). |
| [GitHub Copilot](../docs/agent-plugin.md#github-copilot) | Send the setup message or install the plugin from [Awesome Copilot](https://awesome-copilot.github.com/plugin/pmx-canvas/) or [directly from GitHub using the CLI](../docs/agent-plugin.md#github-copilot). The plugin adds a side panel in the Copilot app. In VS Code or the CLI, open the board in your browser. |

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

Check the account before you approve. The connection covers every board you can access on that Box, with your permissions on each. To tell your assistant which board to use, send the address of the open board. Keep invitation links private. [See the steps and requirements for each app](../docs/personal-box.md#connect-from-a-shared-board-link).

## Use Canvas on your own

You can write notes, add files and connect cards without AI. To start a local board:

1. Install [Bun](https://bun.sh/docs/installation) version 1.4.4 or newer. Bun runs Canvas on your computer.
2. Open a terminal, the app where you type commands. Run `bun add -g pmx-canvas` once while online. Follow any instructions Bun gives you about your `PATH`.
3. In the folder where you want to keep your boards, run `pmx-canvas`. Open the address shown in the terminal if your browser doesn’t open automatically. Create a board from Home. Leave the terminal open while you work.

Run `pmx-canvas` in the same folder to return. Local boards work offline without an account. Cloud assistants and embedded web pages may still need an internet connection. You can [connect an assistant later](../Readme.md#connect-your-local-agent).

## Give your assistant two notes

For this exercise, you and Anna are planning a lakeside cabin. Save [this photo of the land](plot.webp) and drag it onto a new board. Add two notes:

1. **Our wish list.** A cabin for four, a deck facing the lake and a budget of £50,000. There’s an old pine on the flat ground. The land slopes up to the right.
2. **Anna’s note.** Can we keep the old pine? Grandpa planted it.

Choose **Add to context** on the photo and the wish list. The pins turn blue. In your assistant’s chat, ask:

> Read my pins and inspect the photo. Where could we build the cabin? Sketch one idea on the canvas and connect it to the wish list. A simple diagram is fine. What would we have to give up?

Now pin Anna’s note too. Ask your assistant to read the pins again and put a second idea beside the first one. Which would you choose? Add your reasons to the canvas so everyone can see what led to the decision.

## Test one idea

Ask your assistant to compare the sites using these fictional prices:

> Add a calculator to the canvas. The cabin and deck cost £39,000. Preparing the ground costs £2,000 on the flat or £6,000 on the slope. The outside boards cost £7,000 in cedar or £4,000 in local larch. Let me change the site and wood. Show how much we’re over or under £50,000.

Choose the slope and local larch. Save the result in a note and link it to Anna’s note and the sketch. That gives the next chat the numbers even if the calculator resets.

> **Our decision:** Build on the slope to keep Grandpa’s pine. With larch, the cabin costs £49,000 including £6,000 for foundations. Our limit is £50,000.

The example sketches and prices are for exploring ideas, not construction plans or quotes.

## What else can a card hold?

- Gather your sources. Put photos, web pages, PDFs and spreadsheets next to your notes.
- Look for patterns. Compare quotes from two suppliers or chart a year of energy bills.
- Explain a choice. Link the option you picked to the evidence and the alternatives you considered.
- Try something out. A card can hold a calculator, a working prototype or a link to another board.

If you’re building an integration, the [technical card reference](../docs/node-types.md#overview) lists the formats and fields.

## Find your boards and continue in a new chat

Canvas saves the cards, links and pins in your workspace. You can come back to the work even if the new chat has no history of it.

1. In **Home**, select your cabin board. Choose **More** → **Move…**, pick a folder or enter a new name, then choose **Move board**.
2. If you keep supplier quotes on another board, right-click a blank spot on the cabin canvas and choose **Link to board…**. From Home, use **Map** to see how boards connect or search for a card, board or folder by name.
3. Open the cabin board. Pin Anna’s note, the sketch you chose and [your decision note](#test-one-idea). In a new chat with a connected assistant, ask:

> Read my pins on the cabin board. Why did we choose the slope? If the foundations cost £2,000 more, can we still afford that design? Add the revised total next to the original.

The new total should be **£51,000**, or **£1,000 over budget**. Check the answer against your note. If you use a cloud assistant, its provider can see the content it reads. Pins guide your assistant; they don’t restrict its access.

## Share a board

**A local board link works only on your computer.** Local Canvas has no sign-in, so keep it off the public internet.

**Send a copy.** Choose **Export**, review the contents, then choose **Export → Download**. Anyone can open or forward the HTML file. It won’t show later edits. Check for private details before sending it. Version 0.14.1 can include full file paths with your username.

**Work together live.** Use a hosted board with sign-in. On your own server, start with [Docker Compose](../docs/self-hosting.md) or [run Bun directly](../docs/self-hosting.md#plain-bun-host). You can also use [a personal Amp Box](../docs/personal-box.md#set-up-the-deployment). Hosting starts with an empty workspace and leaves your local boards on your computer.

1. If you’re the owner or an admin, open the board and choose **Share**. From **Home**, the default is **All boards**, including future ones.
2. Choose **Can view**, **Can comment** or **Can edit**, then **Copy invite link**. The regular board link doesn’t grant access.
3. Send the invite privately. The first person to accept it sees the whole board, including attachments and future edits. Each person chooses their own pins.

In an Amp orb, [sharing the portal](../docs/amp-plugin.md#collaboration-and-names) gives access to every board in that Canvas workspace.
