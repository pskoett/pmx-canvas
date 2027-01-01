# Share a local board with Pi Roam

The Pi Roam plugin lets people work together on a local board without setting up a hosted Canvas server. Guests join in a browser. Their edits go straight to your original board.

Keep Canvas and Pi Roam running on the same computer. If people need access while it's off, use [your own server](self-hosting.md) or a [personal Amp Box](personal-box.md#set-up-the-deployment).

First time sharing? [Install the plugin](#install-the-plugin). Already invited? [Join the board](#join-a-board).

If the board already lives on a personal Amp Box, [connect Pi with the Box's MCP URL](personal-box.md#connect-from-a-shared-board-link). You don't need the local plugin.

## Try the Mac prototype

In a private local board chat, choose an image model through **Compatible endpoint** using OpenAI Chat Completions and ask “What’s visible?” or “Did that card render?” Check the preview and provider, then choose **Share once** or **Cancel**. Pi receives the visible board or the visible part of one card, including blank areas. Chat and desktop pixels stay out. The image goes into the next model request only. The provider may retain it, and the reply stays in chat.

Keep the board open and let viewers finish loading. Pi cannot share the previous view during a refresh or after a failed edit preview. Use self-contained HTML and embedded raster images. A viewer that needs outside resources can reopen for browsing, but blocks sharing. Hosted boards, additional chat readers, private cards, unsaved edits and viewers with live work data also prevent inspection. This includes graph and JSON Render cards by default. Typing inside an embedded viewer blocks inspection until the page reloads. Save your work before reloading.

PMX Canvas is an open-source Pi Roam app. The Apple Silicon prototype requires macOS 26.2 or later. It includes [Pi Roam 1.12.0](https://github.com/earendil-works/pi/tree/v1.12.0/apps/roam), Canvas, Node and Bun. Earendil's [MIT notice](https://github.com/earendil-works/pi/blob/v1.12.0/LICENSE) is in `Contents/Resources/Pi-LICENSE`. Unzip it, move **PMX Canvas** to Applications and open it. The build is ad hoc signed, not notarized. If macOS blocks it, verify the download before choosing **System Settings → Privacy & Security → Open Anyway**.

**Connect to server…** takes the HTTPS root address of a trusted PMX server. Verify the sign-in host in the window title before continuing. Press **⌘B** to switch boards in the same window. The title shows **On this Mac** or the server name. Hosted edits go directly to that server. If sign-in expires, choose **Connection settings → Open workspace**. Save drafts before **Disconnect** closes that server’s boards and clears its browser sign-in. It doesn't delete boards, revoke agent connections or sign you out on other devices.

After workspace login, choose **Sign in for Pi** under the server name. Review the server and approve access inside PMX using your workspace sign-in. The sheet closes and Boards shows **Pi connected**. PMX sets up the MCP connection once for the workspace, without a chat request or manual server configuration. Model sign-in is separate under **Connect an AI**.

Open a linked board once. The next launch returns to it. A missing local board opens Home. If PMX cannot verify your hosted board and account, it shows **Boards & connections** instead. The PMX logo, **⌘B** and **Settings** (⌘,) open this overview. Click **‹ board name** for folders and boards at the current location. Both **Open board** and **Return to** restore the linked local board’s conversation. Opening a board never creates a Pi link. Removing or replacing the link closes Chat.

Choose the chat bubble below the logo or press **⌘J** to open Pi on the left. **Insert board link** adds the current board’s address without sending it. **File → Pi session** opens a linked local board’s Roam session. This app has its own Roam profile, separate from a standalone Pi install. The built-in chat uses Pi’s model picker. Other compatible agents can connect independently to a [self-hosted server](self-hosting.md) through MCP. They do not replace Pi inside the app.

With one verified local session, **Chat** opens directly. With several, choose a named conversation in **Boards & connections**. Check the chat readers under its name. If readers are unavailable, don’t assume the conversation is private. Roam controls access to the transcript separately from the board. Use **⌘B** to choose another session. PMX remembers your choice for that board on this Mac. If the link disappears, choose again before sending. Retry blocked card requests after choosing. PMX won’t resend them automatically.

On a local board, choose **New Chat** beside **Close** to open an empty Pi conversation on the same board. For example, **Test · 2** opens beside the same cards. Use **File → Boards & connections** to return to **Test** and its history. The **+** in the message field attaches files.

Open **Account** in the Mac title bar, click your board avatar or choose your name in the Pi session header. **Pi profile** opens personal preferences. **Pi settings** opens the same Global settings sheet from Account and from Boards & connections. Choose **Done** to return to where you were. **Remote access** opens Radius for this Mac’s bundled Pi. You can use your existing Radius account, but you must authorize this Pi separately. Remote access stays off until you enable it.

On a full board, look under **On this Mac** or the server name for **Canvas settings**, including themes, and **Change display name** or **Manage account**. Use **Share** on the board for invitations.

**Settings** (⌘,) opens **Boards & connections** in the last active board’s theme. The Mac app remembers those colors when you quit.

Each hosted board has its own conversation on this Mac. Switching boards closes chat. A new workspace connection starts fresh conversations. An authorized MCP connection can reach every board the approving account can access, subject to its role. Disconnecting the workspace leaves the local conversation and agent credentials in Roam. Revoke agent access under **Connections** on the server.

AI provider terms are separate from Pi's license. Use your own API keys for testing. Don't use Pi's Google AI Ultra client or Claude subscription login in this prototype.

Choose **New board on this Mac** to work locally without an account. Use **⌘B** to reopen a board or choose **Connect an AI**. Open **Chat** in a board to select a model. Messages and board content used by the agent go to the provider. If setup stopped before linking a board, finish linking during the same launch. After restarting, open the existing board in a new session instead.

On a linked local board, attaching a document alone does not start Pi. **Ask agent to import** authorizes processing and opens the board’s chat. Only the conversation that received the request can discover that pending import. If no model was selected or you restarted the app, choose the intended conversation and model, then use **Send request to Pi** on the same attachment. The Mac reader extracts text from XLSX, DOCX, text PDFs and UTF-8 files in pages. It does not perform OCR or evaluate spreadsheet formulas. Check the Markdown draft before choosing **Add to board**. Cancellation prevents a later draft from being accepted but cannot recall data already sent to a provider.

Prompt cards, replies, recipe refreshes and steering use the linked conversation. Explicitly addressed external agents still use their own inboxes. A mismatched board link blocks Chat and direct requests. Return to **Boards & connections** and open the session linked to the intended board. Hosted boards use their server’s existing MCP workflow.

After signing in, choose **Make** to save the provider. Open **Pi settings** from Boards to manage it. Local boards open in the full Canvas workbench. Use the upload arrow for files or drop them from Finder. PDF and DOCX cards retain the original file. Attaching a document does not give Pi its contents.

Pi can consult the bundled PMX authoring guide and remove individual shared items on a linked local board. Use Undo to reverse a removal. Clearing or permanently deleting the board requires its owner to confirm the named board in Session chat within five minutes. A change to board content invalidates approval. Clearing saves a recovery snapshot. Permanent deletion does not.

On a linked local board, choose **Share** beside **Present**. Check the board and session names, then choose **Create link**. **Done** closes the sheet without moving the board. The invitation grants board access only. It does not grant access to Pi chat or permission to send messages. Other sessions can grant access to the same board separately.

Only the Pi owner with editing rights sees **Share**. If several sessions link to this board, choose the intended conversation in **⌘B** first. Choose **File → Pi session** for shared context and Review. Local-only pins are separate. Pi gets board-specific instructions and examples directly in its session, without installing global skills or starting another Canvas server.

Use the sliders at the bottom left of a local board for **Settings → Theme**. The local workspace saves your selection. **Chat**, **File → Pi session** and its **Share board** dialog use the same theme. Standalone Pi keeps its own preferences. At launch, the Focus Field logo appears over your desktop until the window is ready. The window uses the last board’s background, initially Daylight, even if Chat was closed.

The prototype uses its own `~/Library/Application Support/PMX Canvas Prototype` folder. Quit the app before copying it. To build from source on Apple Silicon with Xcode, Bun and npm, run `bash scripts/mac/build.sh` from the repository root. The last line gives the ZIP path.

## Open your board in Pi

Start in a private project or session. In a shared one, existing members may already have access.

1. Open your project in Pi Roam. To create one, click the arrow beside **New** and choose **New project…**. Pick a folder, select **Private** and choose **Make**.
2. Press `Ctrl+K` and choose **Switch app… → PMX Canvas**.
3. Under **Choose a local board**, select your board and choose **Open**. To start a new one, enter a name and choose **Create board**, then **Open**.

In a session, choose **Chat** beside the PMX logo to open the same conversation you see in Coding. Ask Pi to add a checklist, choose **Add to context** on the card, then ask Pi to revise it. Choose **Close** to return to the full board. Pi Roam handles model selection and sign-in.

Chat requires access to the session’s conversation. A board invitation alone doesn’t grant it. If you opened a project without a session, start a session there first. Click the **PMX logo** to bring back Pi’s navigation and `Ctrl+K`.

**Check the board before sharing.** Guests see the cards and annotations shown in Pi, including later edits. The plugin hides linked files, uploads and groups containing them. Pi can search all shared cards, even ones you haven't pinned.

## Invite someone

Guests on other devices need a Pi Roam address they can reach. You can enable remote access through Radius with `pi-roam login --radius` or from the invitation below. Keep the local Canvas address private because it has no sign-in.

1. In the Canvas toolbar in Pi, choose **Share → Create link**. Check the board name. A session invitation can give guests access to more than the board.
2. Under **Their role**, choose **Viewer** to look around, **Participant** to comment and vote, or **Editor** to change cards.
3. For one guest, choose **Options → Uses → One use**. Check **Valid for** and choose **Create link**.
4. If Pi says the link only works on this device, choose **Turn on remote access** and follow the Radius sign-in steps. Once online, reopen **Share**, find the invitation under **Share by link** and choose **Show link**.
5. Choose **Copy** and send the invitation privately. Never send your owner sign-in link.

## Join a board

Open the invitation in your browser. Enter your name if asked and choose **Join**. You don't need to install Canvas or connect an AI model.

If the board opens in Pi's **Coding** view, choose **⋯ → Fit all** to see all the cards. For the full Canvas view, ask the owner to send you the link from **Share → Copy board link**. That link works after you join. It doesn't grant access.

Participants and editors can select a card and open **Review** to post a comment or vote. Participants see **Commenter** here. Comments and votes in **Review** stay in this Pi session.

If the owner has [enabled interactive cards](#enable-interactive-cards), participants and editors can also answer a poll directly on the card. Canvas saves those answers with the board.

## Stop sharing

In **Share**, revoke the invitation to stop new people joining. Select **Also revoke access** to remove access granted through that link. Check **People with access** for other permissions, including those inherited from the project or session.

## Install the plugin

Only the owner needs the plugin. The `pmx-canvas` npm package doesn't include it. Build Canvas and the plugin from the same release using [Node.js](https://nodejs.org/) 26.15.1 or newer, [Bun](https://bun.sh/docs/installation) 1.4.4 or newer and Git. Skip the first command if you already have Pi Roam 1.12.0.

```sh
npm install -g @earendil-works/pi-roam@1.12.0
git clone https://github.com/pskoett/pmx-canvas.git
cd pmx-canvas
git switch --detach v0.15.1
bun install --frozen-lockfile
bun run build
```

If guests will answer interactive cards, [enable interactive cards](#enable-interactive-cards) before starting either server.

Stop any other Canvas process using this project. Replace the path below with the full path to the folder containing your `.pmx-canvas` directory. Leave this terminal open.

```sh
PMX_CANVAS_WORKSPACE_ROOT="/path/to/project" bun run start
```

Open a second terminal in the `pmx-canvas` source folder. If Canvas printed a port other than `4313`, set `PMX_CANVAS_PORT` to that number before starting Pi. Restart Pi with that setting if it's already running.

The first command starts Pi if needed and prints a one-time **owner sign-in link**. Keep it private. Run the commands one at a time and approve the plugin installation when asked.

```sh
pi-roam login --link
pi-roam plugin install ./plugins/pi-roam
pi-roam plugin list
```

Check that `pskoett.pmx` is **on**. Keep the source folder in place. Open your owner link and [choose your board](#open-your-board-in-pi).

## Enable interactive cards

Skip this step for ordinary board sharing, edits, comments and votes in **Review**.

For [interactive cards](node-types.md#interactive-cards), Pi needs to tell Canvas who is answering and what they're allowed to do. Generate one random secret in a password manager. Keep it out of cards, chats and invitation links.

Set `PMX_ROAM_SECRET` to the same value in both terminals before starting Canvas and Pi Roam. Restart both if they're running. In Bash, run these commands in each terminal, pasting the same secret when asked:

```bash
export PMX_ROAM_SECRET
read -rs -p 'Shared secret: ' PMX_ROAM_SECRET
```

To check, invite a **Participant** to answer the poll and reload the page. Their choice should still be selected. For a sealed poll, the owner must choose **Reveal totals** in Pi. Opening the same board in standalone Canvas shows a separate vote.
