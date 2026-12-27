# ChatGPT on the web

You can connect ChatGPT to a shared Amp Box board without installing Canvas.
For a local board, use [Codex](codex.md) in the ChatGPT desktop app.

## Connect a shared board

ChatGPT calls a custom MCP connection a **plugin**. You connect to a server you already
have access to. The board stays in your browser.

1. On a [shared Amp Box board](personal-box.md#connect-from-a-shared-board-link), choose
   **Connect agent → ChatGPT → Copy MCP URL**. Use that URL, not the invitation link.
2. Open [ChatGPT Plugins](https://chatgpt.com/plugins). Reconnect an existing plugin for
   that URL, or choose **+ → Add custom MCP server**. Enter the name and URL, choose
   **OAuth → Client ID Metadata Document (CIMD)** and review the permissions before installing.
3. Sign in with the Canvas account that has board access. The connection covers every board
   that account can access, within its role on each. In a new chat, select the plugin and
   send the board link with your question.

Your [ChatGPT plan and workspace settings](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)
determine which tools you can use. The separate experiment to display a canvas inside ChatGPT
is a [private preview](mcp.md#private-mcp-app-preview), not an installable native panel.
