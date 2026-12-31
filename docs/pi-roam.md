# Share a local board with Pi Roam

The Pi Roam plugin lets people work together on a local board without setting up a hosted Canvas server. Guests join in a browser. Their edits go straight to your original board.

Keep Canvas and Pi Roam running on the same computer. If people need access while it's off, use [your own server](self-hosting.md) or a [personal Amp Box](personal-box.md#set-up-the-deployment).

First time sharing? [Install the plugin](#install-the-plugin). Already invited? [Join the board](#join-a-board).

If the board already lives on a personal Amp Box, [connect Pi with the Box's MCP URL](personal-box.md#connect-from-a-shared-board-link). You don't need the local plugin.

## Open your board in Pi

Start in a private project or session. In a shared one, existing members may already have access.

1. Open your project in Pi Roam. To create one, click the arrow beside **New** and choose **New project…**. Pick a folder, select **Private** and choose **Make**.
2. Press `Ctrl+K` and choose **Switch app… → PMX Canvas**.
3. Under **Choose a local board**, select your board and choose **Open**. To start a new one, enter a name and choose **Create board**, then **Open**.

Canvas hides Pi’s navigation by default. Click the **PMX logo** to bring it back, then press `Ctrl+K` and choose **Switch app… → Coding** to chat with Pi. Click the logo again to hide navigation. The Coding pane keeps Pi’s tabs and chat visible.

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

If guests will answer polls or use shared calculators, [enable interactive cards](#enable-interactive-cards) before starting either server.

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

For [polls and shared calculators](node-types.md#interactive-cards), Pi needs to tell Canvas who is answering and what they're allowed to do. Generate one random secret in a password manager. Keep it out of cards, chats and invitation links.

Set `PMX_ROAM_SECRET` to the same value in both terminals before starting Canvas and Pi Roam. Restart both if they're running. In Bash, run these commands in each terminal, pasting the same secret when asked:

```bash
export PMX_ROAM_SECRET
read -rs -p 'Shared secret: ' PMX_ROAM_SECRET
```

To check, invite a **Participant** to answer the poll and reload the page. Their choice should still be selected. For a sealed poll, the owner must choose **Reveal totals** in Pi. Opening the same board in standalone Canvas shows a separate vote.
