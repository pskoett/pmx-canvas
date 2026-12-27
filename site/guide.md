# Your first board

You and your AI assistant can add and edit cards on the same canvas in real time. Pin the files, notes or photos you want it to use next. Ask it to put the result beside the evidence so you can check the answer and build on it in a new chat.

## Open a board

- [Meet PMX Canvas](../#top) without an account or an assistant. Pin **Your budget**. The pin turns blue and says **not read**. In the example chat, choose **Send prompt**. Watch the assistant read your cards and add an estimate. Try **Larch** to see what changes.
- [Open the full project](../#cabin). Watch two assistants turn a photo and a wish list into a plan, or choose **Skip build**. Pin **Anna’s note**, then choose **Send prompt** to ask for a second design that keeps the tree. Compare the sketches and the cost. **Reset** replays the demo.
- [Join a shared board](../Readme.md#join-a-hosted-board) if someone invited you. Open the invitation, sign in and bookmark the board.
- Start your own board [with an assistant](#pick-an-assistant) or [on your own](#use-canvas-on-your-own). The board lives in the workspace where you start Canvas.

The demos show a separate assistant app with prepared replies. No message leaves the page. On your own canvas, pinning chooses what you want the assistant to use. To start the work, ask in your connected assistant’s chat.

## Pick an assistant

Start with the assistant you already use. PMX Canvas works with **any AI assistant that supports MCP**. MCP (Model Context Protocol) is a standard for connecting an assistant to tools. The assistants below have quick setup paths. If yours isn’t listed, you can still connect it.

### In a new workspace

Choose one setup path. The [PMX Canvas skill](../Readme.md#with-your-agent-recommended) can guide your assistant through installation. A plugin connects it to the board directly.

| Assistant | Where to start |
| --- | --- |
| [Amp](https://ampcode.com/) | Start a browser thread in an [orb](https://ampcode.com/docs/orbs). Use the [Amp plugin](../docs/amp-plugin.md#start-in-an-orb) to open the Canvas portal and bind the thread to a board. |
| [Claude Code](https://code.claude.com/docs/en/quickstart) | Start `claude` in your project folder and [send the setup message](../#start). |
| [Codex](../docs/codex.md) | In the [ChatGPT desktop app](https://learn.chatgpt.com/docs/app), add Canvas under **Settings → MCP servers**. Ask Codex to open your board beside the chat. |
| [GitHub Copilot](../docs/agent-plugin.md#github-copilot) | Install from [Awesome Copilot](https://awesome-copilot.github.com/plugin/pmx-canvas/) or [directly from GitHub using the CLI](../docs/agent-plugin.md#github-copilot). Open the board in the Copilot app’s side panel or, for VS Code and the CLI, in your browser. |

**Using another assistant?** The [PMX Canvas plugin](../docs/agent-plugin.md) works with clients that support Agent Plugins 1.0 and local MCP servers. Both this plugin and the Amp plugin need [Bun](https://bun.sh/docs/installation) where Canvas runs. They include the MCP connection.

**Without a plugin**, [copy the setup message](../#start) and paste it into your assistant’s chat. Review what it wants to install before you approve it. Open the board link it gives you. If your assistant can’t open the link in the message, [install the Canvas skill](../Readme.md#quick-start-local-canvas) first.

You can also [add Canvas in your assistant’s MCP settings](../Readme.md#mcp-setup). For a local board, the assistant needs access to the computer running Canvas. For a hosted board, ask the owner for the MCP server URL and check that your assistant supports the host’s sign-in method.

### On a shared board

If you’ve been invited to a board on a personal Amp Box, open the board and choose **Connect agent**. The owner or an admin needs to allow agent access for your account. You don’t need to install Canvas locally. Hosting uses a source build, separate from the local npm release.

| Assistant | How to connect |
| --- | --- |
| Amp | Choose **Connect in Amp** and send the setup message. |
| ChatGPT | [Add the board’s MCP server](../docs/chatgpt.md#chatgpt-on-the-web) in **ChatGPT Plugins** on the web. Your plan and workspace permissions determine which tools you can use. |
| Claude | Choose **Connect in Claude** for the web or desktop app. |
| Claude Code | Choose **Copy setup command** and run it in your project’s terminal. |
| GitHub Copilot | Add the MCP URL in the Copilot app, or choose the VS Code or CLI instructions. |

Check the account and permissions before you approve the connection. [See the steps and requirements for each app](../docs/personal-box.md#connect-from-a-shared-board-link).

## Use Canvas on your own

You can write notes, add files and connect cards without AI. To start a local board:

1. Install [Bun](https://bun.sh/docs/installation) version 1.4.4 or newer. Bun runs Canvas on your computer.
2. Open a terminal, the app where you type commands. Run `bun add -g pmx-canvas` once while online. Follow any instructions Bun gives you about your `PATH`.
3. In the folder where you want to keep your boards, run `pmx-canvas`. Open the address shown in the terminal if your browser doesn’t open automatically. Create a board from Home. Leave the terminal open while you work.

Run `pmx-canvas` in the same folder to return. Local boards work offline without an account. Cloud assistants and embedded web pages may still need an internet connection. You can [connect an assistant later](../Readme.md#connect-your-local-agent).

## Give your assistant two notes

Try the cabin project on your own board. Save [the sample photo of the land](plot.webp) and drag it onto your canvas. Add two notes:

1. **Our wish list.** A cabin for four, a deck facing the lake and a budget of £50,000. There’s an old pine on the flat ground. The land slopes up to the right.
2. **Anna’s note.** Can we keep the old pine? Grandpa planted it.

Choose **Add to context** on the photo and the wish list. The pins turn blue. In your assistant’s chat, ask:

> Read my pins and inspect the photo. Where could we build the cabin? Sketch one idea on the canvas and connect it to the wish list. A simple diagram is fine. What would we have to give up?

Now pin Anna’s note too. Ask your assistant to read the pins again and put a second idea beside the first one. Which would you choose? Add your reasons to the canvas so everyone can see what led to the decision.

## Test one idea

Give your assistant the fictional prices from the demo:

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

Choose **Export** to save an offline copy that opens in a browser. Check it before sharing. Version 0.14.1 can show full paths to linked files, including your computer’s username.

For live collaboration, [host a board](../docs/self-hosting.md) and invite your team. Use the guide’s source build. The local npm package doesn’t require sign-in, so keep it private. Each person on a shared board can choose different pins for their own assistant.
