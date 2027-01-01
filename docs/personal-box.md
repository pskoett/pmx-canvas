# Personal Amp Box

An Amp Box keeps Canvas online so you can share boards and connect your own assistant. If someone invited you, open the invitation, sign in and bookmark the board. You don’t need a local installation. To run your own Box, [deploy from source](#set-up-the-deployment). The local npm package doesn’t provide this service.

## Connect from a shared board link

On Home or a shared board, choose **Connect agent**. In **Use your agent**, pick the client you use. If you already have a connection, open **Sessions & setup** on the board to add another. If agent access is off, choose **Share → Request access**. You can ask for agent access without changing your board role.

| Client | How to connect |
| --- | --- |
| Amp | Choose **Connect in Amp** and send the setup prompt. For manual setup, choose **Copy MCP URL**, then **Open Amp integrations**. |
| ChatGPT web | Choose **Copy MCP URL → Open ChatGPT Plugins**. Reconnect the plugin for that URL or [add a custom MCP server](chatgpt.md#chatgpt-on-the-web) with OAuth. |
| Claude web or desktop | Choose **Connect in Claude**, check the name and URL, keep Claude’s published identity and connect. The desktop app uses the same account connection. Your organisation may require an owner to add it first. |
| Claude Code | Choose **Copy setup command**. Run it in your project’s terminal. It adds this Box’s server and opens sign-in. For Claude Code on the web or desktop, use the Claude connection above. |
| Pi | Choose **Copy setup prompt** and paste it into a Pi Roam session. On the cards Pi shows, choose **Make**, then **Sign in**. If your Pi address starts with `https`, choose **Use a local return address instead** when you sign in. Other sessions connect separately. To connect them all, use the steps under **Connect every Pi session**. |
| GitHub Copilot | Choose **Copy MCP URL → Open GitHub Copilot app**. Under **Customize → MCP**, add a custom HTTP server named `pmx-canvas` and paste the URL. For VS Code or the CLI, expand **Use VS Code or Copilot CLI**. Choose **Connect in VS Code**, or run the copied command and then `/mcp auth pmx-canvas`. |

Sign in with the Canvas account that has board access. If sign-in opened another tab, return to the original tab and reload. Check the requesting client, your account and its provider. **Review access** shows the permissions. ChatGPT can go straight to consent. The account you use for your assistant can differ from your Canvas account.

**Allow access** lets the client use every board you can access, limited to your current role on each. If the account is wrong, choose **Decline**, sign out of Canvas and reconnect with the right account. You don’t need a client secret. Use **Manage** to review connections.

## Work on a shared board

You can also give the link to a connected agent directly. The `board` query parameter is the `boardId` for `canvas_get_layout`. A client fetching a board link without cookies or an HTML Accept header receives the public MCP address and that same ID, not board data. A personal OAuth connection works across the boards you can currently access. Creating or joining a task is optional.

For an [interactive card](node-types.md#interactive-cards), put the definition in an HTML card. Canvas saves answers from people with **Can comment** or **Can edit**. People with **Can view** can follow the results. Only the owner can close a sealed poll and reveal its totals.

For custom HTML, put the document itself in the card. Hosted boards can't load a [Web App](node-types.md#web-app) from your computer. If your own JavaScript needs to share data across browsers, provide an API it can reach.

Choose **More actions → Open in new tab**, or **Open in tab** in focus mode, to view a graph, JSON Render, HTML, Mermaid, MCP app or webpage card on its own. The link identifies the board and card; it grants no access. It also works for a signed-in reader of that board.

In a browser with WebMCP, `find_cards` searches the open hosted board for up to five titles and saved passages without moving your view. Markdown links contribute their visible text. `inspect_selection` reads selected cards and `show_connections` highlights their links. When you ask to see a source, `show_card` can focus a match in your tab even if nothing was selected. Changing selection or opening an editor invalidates the search for navigation. None of these tools edit cards, read drafts, inspect embedded apps or search other boards. Local boards, the Library and separate card tabs do not offer them.

Focusing a card this way leaves newly visible embedded viewers paused until you interact with the board. This keeps an embedded app or an automatic card resize from writing to the board on the agent’s behalf.

The top bar shows who is working on this board: each person's agent once, with its owner and activity. Your own agents stay there while idle. Select an agent to open its details in **Sessions & setup**. When more than three are listed, select the count to see everyone.

On a connected board, **New task** opens the task composer. Dismiss an unfinished prompt and **Resume draft** reopens it with its scope while you stay on the board. Select cards and choose **Start agent** to start with that selection. Click the scope pill to see the card titles or switch to your pinned cards or the whole board. Enter or Cmd/Ctrl+Enter prepares the handoff; Shift+Enter adds a line. Amp and the GitHub Copilot app open a prefilled prompt for you to review and send. For other clients, copy the handoff into the connected client. Only the chosen connection can retrieve the instruction and the cards in your chosen scope. When the agent joins, it learns whether those are the selected cards, your pinned cards or the whole board. If your pins change before you start a pinned task, Canvas refuses it so you can review the scope. **Sessions & setup** lists each agent once. **Details and End** shows your agent's sessions, its tasks waiting to start and the status of your messages. End one session, cancel one task, or choose **End all**. Canvas shows what stops and what is not affected before you confirm. The agent's message setting applies to all its sessions. The panel also holds past sessions, **Manage**, and **Copy board link** for existing conversations.

If you have several active connections for the same client, Canvas preselects the most recently used one, preferring an Amp web connection for the Amp composer. You can change **Personal connection** before starting the task. Connections with the same name also show when you connected them. Claude tasks have no connection to choose: a handoff for **Claude Code** or **Claude (web/desktop)** works in any Claude app you connected, and the first one to join keeps the session.

Use a local session in the [GitHub Copilot app](https://docs.github.com/en/copilot/how-tos/github-copilot-app/customize-github-copilot-app). Your organisation must allow the app and this MCP server. GitHub.com chat does not add arbitrary tools, and [Copilot cloud agent](https://docs.github.com/en/copilot/concepts/customizations/mcp) does not support this server’s personal OAuth flow. The app, VS Code and CLI share one connection, though each can ask you to sign in. For VS Code or CLI, paste **Copy handoff** into the connected session. Open hosted boards in a regular browser to use the sandboxed HTML, graph and JSON Render viewers. The [Awesome Copilot plugin](agent-plugin.md#github-copilot) is for local boards.

ChatGPT may ask for confirmation before writing. Check [OpenAI’s plan and admin requirements](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt). For client details, see [MCP OAuth](https://developers.openai.com/plugins/build/auth), [Claude’s install-link format](https://claude.com/docs/connectors/building/directory-vs-custom), [Claude Code’s MCP login](https://code.claude.com/docs/en/mcp#authenticate-from-the-command-line) and [Copilot’s task launcher](https://docs.github.com/en/copilot/how-tos/github-copilot-app/open-with-deep-links).

ChatGPT discovers the issuer and `canvas:session` scope from the MCP endpoint’s HTTP 401 challenge. Canvas fetches [ChatGPT’s published client metadata](https://chatgpt.com/oauth/client.json). The common token authentication method is `none`: no client secret, client ID entry or DCR is needed. ChatGPT sends the `/mcp` resource on authorization and token exchange, uses S256 PKCE and receives `iss` at `https://chatgpt.com/connector_platform_oauth_redirect`. The gateway checks the token and current board permissions before serving data. This is server-wide OAuth, not anonymous discovery followed by per-tool sign-in.

MCP clients that support [Skills over MCP](https://modelcontextprotocol.io/extensions/skills/overview) can load `skill://working-on-canvas/SKILL.md` from the authenticated Box. It explains direct board access, session handoffs and steering. The Box does not serve the local CLI or tooling skills.

Each active board session has a cursor labeled with the agent and the signed-in person's name. Everyone on the board sees it move when the agent reads, creates or edits a card, whether it arrived directly or through a handoff. Before its first position is known, the cursor stays in the upper-left corner as you pan or zoom. Its label stays beside it and hides if it would cover a card or control. Cursors on the same card stack with fixed spacing. Ending a session removes its cursor without disconnecting the reusable OAuth connection.

An agent can submit a whole stroke or extend it in several edits. The ink grows along the curve with the cursor at its tip. With reduced motion enabled, the complete update appears immediately. Your own pen draws directly under the pointer.

When the agent changes direction, its cursor moves from where you see it. If the agent links to the card it just created, the cursor stays on that card. Other links visit the connected cards on this board. Batch moves visit the updated cards in order. The notification shows the latest connection; open **Updates** to see recent changes.

For separate direct agents on one OAuth connection, start each with `canvas_get_layout` using the board ID and a fresh `threadKey` UUID, then use its returned `sessionId`. Board-only calls with no thread key or session ID share the connection's default cursor on that board. A board read with `canvas_get_layout` also returns your own pins on that board as `pins`, never the owner's or another collaborator's. Task selections and current cursor positions do not change the pin count in the top bar.

For placement, `canvas_get_layout` accepts `compact: true` to omit card bodies and viewer data. A read with `id` always returns the full card. For repeated reads, pass `since: "start"`, keep the snapshot, and use its `cursor` as `since` on the same session and in the same format. Replace the snapshot when `reset` is true, including after structural changes or a missing baseline. Otherwise replace the returned cards by ID. Always take the latest `pins`, `revision` and `cursor`. Pins can change independently of the board revision.

Board collaborators see activity and receipts, not other people's private instructions or steering. The board composer lists each of your agents once. Canvas sends each new instruction to the most recently active listening session of your agent on this board. If none is listening, it uses the session it heard from last. If that session restarts or stays silent for five minutes before pickup, another session of your agent on this board can pick it up. Ending a session cancels its unread messages, and the preview lists them first.

**New task** asks the agent to listen for follow-ups after reporting its result. The launch link or initial handoff includes this instruction. There is no second prompt to copy. Opening a board directly does not start listening by default.

**Listening** means the client has a `canvas_steering` claim open. Canvas asks the agent to wait up to 15 minutes per call. A message or End interrupts the wait immediately. An empty result starts another long wait. If the client or gateway reports a timeout, the agent is instructed to switch to 45-second waits for that session. The shorter wait replaces any long request still open on the server. A second timeout stops listening. This depends on the client returning control to the agent. Repeated waits can use agent turns. If the client stops calling, messages queue until it checks again. No plugin or additional credentials are required.

To cancel a wait, close its HTTP request or use **End** on the board. A separate `notifications/cancelled` request cannot identify the chat on this stateless endpoint. If a client sends only that notification and leaves the request open, the wait may still pick up steering until it times out.

Agents leave their session open when they finish. A running agent can pick up a follow-up between steps. Sending a message cannot wake an idle client. Use **Copy prompt** and paste it into the agent's conversation or a new one. **Queued** means the message is waiting. **Picked up, not confirmed** means the agent claimed it. **Received** means the agent acknowledged it. Check the result separately. To stop future calls, disconnect the client under **Connections** in your account menu.

## Manage agent access

Under **People & access → People**, the owner or an admin can change **Allow agents** across a person’s boards. Admins can’t change the owner’s agent access. To disconnect a client without changing board roles, open **Your access → Connections** (**People & access** for owners and admins). The owner sees everyone’s clients, admins see all except the owner’s, and other people see only their own.

**Share → Manage connections → Copy server URL** copies the MCP address. Use `/access` to reach settings without a board link. Sharing a link never connects a client or starts a task.

## Set up the deployment

If you use a shared board, open its link and sign in. After a deployment, choose **Settings → Version & updates → Check server build**. **Reload in a new tab** leaves the original tab open for you to save or copy drafts. This checks the running Box, not npm.

For an existing deployment, compare its deployed commit with reviewed `main`. Pause writes, back up the **live deployment's content** and verify the encrypted off-Box copy using steps 2 and 3 of the recovery drill below. Run the revocation and restore exercise separately on disposable deployments. Content backups exclude access and issuer records.

From the correct project, run `amp boxes deploy --on <namespace>/<box> --name <deployment> --branch main` only after verifying the target and branch tip. Confirm the deployed commit, both services, health, sign-in, a saved board and an existing agent connection. Keep the same deployment, storage and secrets. The [standalone Bun and Docker rollback](hosting-reference.md#upgrade-and-roll-back) does not cover the Box issuer.

A personal Box has one owner and one SQLite workspace. Bun serves the board and a private Node service issues OAuth credentials. The Box starts empty. It doesn’t mount your checkout or sync local boards.

Deploy only to a **personal Box**. Check the owner namespace with `amp boxes show <namespace>/<box>` before deploying. On a workspace Box, members can run live threads against the machine and read operator data directly; the workbench login does not protect that access.

Deploy from the approved `main` commit using `.amp/box.yaml`. The URL must be reachable without an Amp browser session for remote MCP clients. Do not deploy with `--private`. PMX checks data requests itself. Before credentials are configured `/health` returns `configured: false` and the app returns 503.

The Box build packages Node 24.24.0 LTS from the build orb for the private issuer. It rejects other versions; `.agents/setup` installs the tested version. The issuer uses `./box-runtime/node`, not the Box's system Node. The web service still runs on Bun.

**Cutover from writer tokens.** Deploy the gateway and issuer together. `/health` must return 200 before accepting traffic. `/mcp` accepts only OAuth access tokens for this origin; there is no fallback to legacy credentials, pairing or one-time claims. Each person must authorize their MCP client on this origin. Pilot consent on a different hostname does not carry over. Verify `/agent/token` and `/agent/claim` return 404 and an old writer token returns 401. Before rolling back to any version that accepts writer tokens, stop traffic and retire the legacy writer store so rollback cannot reactivate credentials. Never roll back authorization databases from a board backup.

### Prepare the Box for board images

The build ships Chromium. The **runtime host** still needs libraries, fonts and a working browser sandbox. On Ubuntu 24.04, install the following on the Box and refresh the font cache:

```sh
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  libnspr4 libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 \
  libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2t64 \
  fontconfig fonts-liberation fonts-dejavu-core
sudo fc-cache -f
```

If AppArmor blocks Chromium user namespaces, ask the host administrator to allow `userns` only for this deployment’s browser. Replace `<DEPLOYMENT_UUID>` with the exact deployment UUID in `/etc/apparmor.d/pmx-canvas-chrome-headless-shell`. Never use a wildcard for the deployment or disable the browser sandbox.

```text
abi <abi/4.0>,
include <tunables/global>

profile pmx-canvas-chrome-headless-shell /home/user/deployments/<DEPLOYMENT_UUID>/releases/*/box-runtime/browsers/*/chrome-headless-shell-linux64/chrome-headless-shell flags=(unconfined) {
  userns,
}
```

Reload that profile with `sudo apparmor_parser -r /etc/apparmor.d/pmx-canvas-chrome-headless-shell`. Check that the web service uses `PLAYWRIGHT_BROWSERS_PATH="$PWD/box-runtime/browsers"` from `.amp/box.yaml`. Request a board and an HTML card through `canvas_board_image` and read the text in both images. Missing fonts can produce a valid JPEG with no lettering.

### Choose browser sign-in

Set credentials on this deployment only. The Box supplies the HTTPS origin in `AMP_DEPLOYMENT_URL`. Use that origin for each callback, including a custom domain if configured. Set one `PMX_OWNER_ID` and an `APP_SESSION_SECRET` of at least 32 random characters. Keep credentials out of Git. Local Canvas needs none of these settings.

Copy the [Amp](hosting-reference.md#amp-preset), [GitHub](hosting-reference.md#github-preset), [dual login](hosting-reference.md#offer-both-amp-and-github) or [custom OIDC](hosting-reference.md#custom-oidc) example. Omit `PMX_CANVAS_PUBLIC_URL` on a Box. After redeploying, [check sign-in separately from MCP consent](hosting-reference.md#check-sign-in-separately-from-mcp).

| Mode | Client settings | Callback paths |
| --- | --- | --- |
| Amp only (default) | `AMP_OAUTH_CLIENT_ID`, `AMP_OAUTH_CLIENT_SECRET` | `/auth/callback` |
| GitHub only | `PMX_GITHUB_CLIENT_ID`, `PMX_GITHUB_CLIENT_SECRET` | `/auth/callback` |
| Amp and GitHub | Both pairs above and `PMX_DUAL_LOGIN=true` | Amp: `/auth/callback`, GitHub: `/auth/callback/github` |
| Custom OIDC only | `PMX_OIDC_ISSUER`, `PMX_OIDC_CLIENT_ID`, `PMX_OIDC_CLIENT_SECRET` | `/auth/callback` |

Leave unused settings unset. For Amp use the stable Amp subject as owner. For [GitHub](hosting-reference.md#github-preset), register a dedicated OAuth App with the Box origin as homepage, use the callback for your mode and set the owner to `github:<numeric ID>`. GitHub sign-in requests no repository access. With both enabled, either identity can be the one owner. Matching emails never merge accounts, roles or MCP connections.

To add GitHub to an existing Amp Box, keep the Amp client, owner, session secret and data directory. For example, on `https://canvas--pskoett.onamp.dev` register `https://canvas--pskoett.onamp.dev/auth/callback/github` with GitHub. Add the GitHub pair and dual-login flag together, then redeploy. If starting from GitHub only, update the existing GitHub callback and add the Amp pair instead. Verify both choices in separate browser profiles. Existing clients stay with their original account.

**Custom OpenID Connect.** Register a confidential web client with `<deployment origin>/auth/callback`, authorization code flow, `openid profile` scopes and S256 PKCE. Set `PMX_OIDC_ISSUER` to the exact HTTPS issuer, including any realm path, not the discovery document URL. PMX uses `client_secret_basic` if advertised or if discovery omits the authentication methods; otherwise it uses `client_secret_post` if advertised. Configure the client for that method and RS256 or ES256 ID tokens. Optionally set `PMX_OIDC_USERINFO=true` to require a bearer-authenticated UserInfo response whose `sub` matches the signed token. PMX does not use email for authorization.

### Accounts and invitations

The Box refreshes your display name and optional account picture at sign-in. Board comments, including earlier replies, and editing cursors use your account label. Without a name, the Box shows a stable member label. Only the standalone workbench uses an editable guest nickname.

On a board, select the initials beside your account avatar to open **Here now**. It lists each signed-in person viewing this board once, even with several tabs open. **Share** still manages who can access the board.

Open your account avatar and choose **Sign out** to leave the workbench in this browser. Your personal MCP clients stay connected. Choose **Sign in** on the signed-out page to start a new browser session.

If you reopen an old sign-in link, Canvas takes you to Home or your shared access page if you’re still signed in. Otherwise, choose **Sign in again** to start a fresh sign-in. Bookmark the board address, not the sign-in link.

On Home, the owner can pin a board from its card or the **In the agent's context** switch. The **⋯** menu moves, renames, copies or deletes the selected board. Other roles can pin the shared board they have open for their own agent without changing the owner’s pins.

For OIDC, use `oidc:<exact issuer>#<sub>` for `PMX_OWNER_ID` and guest grants. For example, issuer `https://login.example/realms/work` and subject `a72c` give `oidc:https://login.example/realms/work#a72c`. Obtain the subject for **this client** from the provider. Amp keeps its existing bare subject IDs. Switching issuers does not transfer grants or OAuth connections. Grant access to the new IDs deliberately and have each person authorize their client again. Old records are still present if you switch back.

Redeploy after changing settings. Any `PMX_OIDC_` setting selects OIDC; incomplete configuration does not fall back to Amp. `/health` checks configuration, persistence and issuer readiness, not whether upstream sign-in succeeded. The eight-hour browser session stores no provider tokens. A same-origin `POST /auth/logout` clears the browser cookies, not the provider session. Rotating `APP_SESSION_SECRET` also changes the lookup and encryption keys for `oauth.sqlite`. Existing clients must authorize again; do not rotate it merely to sign out one browser.

On a board, choose **Share → Copy invite link** to invite one viewer for that board. On Home, **Share** applies to **All boards**, including future boards. Send the link privately: the first other person to sign in with it gets that role. Each link works once and expires in 7 days by default (1 and 30 days are also available). Under **People & access** in the account menu, the owner or an admin can see who joined, revoke an unused link, change a role or remove it. Expiring or revoking a link does not remove someone who already joined. If they open their used link again, it takes them back while they still have access; it never restores access you removed. Removing a board role leaves any covering All boards role in place. The owner can also [make someone an admin](hosting-reference.md#add-admins-and-replace-the-owner) to manage access.

Invitations created with both providers enabled work once with either account. Only the account that accepts gets access. Older single-provider links still require the original provider. If you return to one provider, keep the owner's provider, restore its single callback and reissue unused dual-login links.

Agent access is off for a new invitee unless the owner or an admin checks **Allow agents** under **Link options**. It applies to the person across their boards. Another invite does not change an existing collaborator's agent setting. Under **People**, disabling agents invalidates that person's tokens; enabling agents again requires a new connection. Existing grants from before this feature keep agent access.

From an accessible board, choose **Share → Request access** to request a higher board role, agent access, or both. The owner or an admin can deny the request or approve some or all of it in **Requests**. The requester sees the decision under **Request access**. Approval never grants access to a different board.

For the OAuth Box, check invitations and client consent in separate owner and collaborator browser profiles. The owner should see both accounts’ clients; the collaborator should see only their own. After disconnecting one client, verify that its MCP call is denied and another authorized client still works. Do not log invite links, codes or tokens.

Also invite a viewer without agents. Confirm they cannot connect until approved. Deny a request, then approve a second request with a lower role than requested. Disable agents under People and check the existing token returns 401, even after agent access is re-enabled. Check the human can still use the board.

The board link is not a credential. Add the Box’s `/mcp` URL as a personal Streamable HTTP server in Amp and complete consent in your browser. Amp manages the credentials. Do not copy tokens into prompts. A browser login alone does not authorize MCP.

Ask your connected agent to make a new board by name. The Box owner's OAuth connection offers `canvas_create_board` (`name`, UUID `requestId`); the result includes `boardId` for adding cards without changing anyone's open board. Shared board roles, including Editor, do not grant board creation.

An owner can organize folders, move boards and manage the Library working-set pins with `canvas_manage_library`. Deleting a folder requires moving its boards and subfolders out first. A subboard is a board linked by a board card on its parent, not a folder: create the child, read its revision, and use `canvas_edit_board` on the parent with `node.add`, `type: "board"`, `data.boardId` and `expectedTargetRevisions` for the child. The link does not share the child with anyone.

The same owner tool can search the Library, read the Home map and review queue, edit folder properties, categories and relation presets, rename or copy a board, and set or reset its Map position. `copy-board` takes a fresh UUID `requestId` and returns `copiedBoardId`. `delete-board` requires `boardId` and the exact current name as `confirmName`: the agent must show both and wait for the human’s approval before calling. Shared roles have no owner Library tool. Their `canvas_set_personal_pin` changes only their own pin. `canvas_export_board` returns the signed-in user's board projection as offline HTML; sending a link or file never changes grants. Share, invites, credentials and agent access remain browser controls.

`canvas_list_boards` lists accessible boards and current roles. Every role sees the same board tools, so a promoted person’s agent can use them without refreshing. Canvas checks the role on each call and says which access is missing. For direct work, address the board by `boardId`. For a handoff, pass the joined `sessionId` on every board tool, including attachments and imports. Any supplied `boardId` or `expectedBoardId` must match. A board ID alone never selects an open handoff: two threads can use the same OAuth connection without sharing private steering or activity. Board resources are direct reads at `canvas://boards/{boardId}/pinned-context`, `canvas://boards/{boardId}/history`, or, with edit permission, `canvas://boards/{boardId}/snapshots`. There is no default board. Calls do not change the board open in a browser.

## Use and check the Box

The hosted agent guidance asks agents to add cards and links as they are ready. One layout action, like aligning a row, can move several cards with `canvas.apply-updates` and takes one Undo. For independent placements, agents can keep the returned IDs and verify the finished layout once. For text edits, the selected or pinned handoff includes the available cards and their content revisions. Agents can rejoin once to verify those same cards together, or check any saved card by ID.

`canvas_edit_board` returns `beforeRevision` and `afterRevision` with card, relation, drawing and layout changes. Use `afterRevision` as the next `expectedBoardRevision` only if `beforeRevision` matches the last observed revision on the same board. This matters because adding a non-group card can succeed after another writer edits the board. Retrying the same request returns its original receipt. Refresh on a gap or conflict, or if the next step depends on the resulting layout. Text edits still use `expectedContentRevision`.

Sponsored editors, including the owner's agent, can create native public webpage cards with `canvas_edit_board` (`node.add`, `type: webpage`, `url`). The Box checks each outbound address and redirect before fetching. A site that blocks embedding can still show a text snapshot.

`canvas_upload_file` puts one file on a board. It accepts a filename and a UUID `requestId`, and returns an `uploadUrl` with a `curl` command for the agent to run with its file path. The link takes files up to 20 MiB, or 3 MiB for images, works for ten minutes, and stops working if the server restarts. It holds the agent’s own access to that one board: Canvas checks the agent and its person’s role again when the bytes arrive, and refuses the file if either has lost access or the agent’s session has ended. Anyone holding the link can use it until then, so don’t share it. Uploading the same bytes again returns the original card; different bytes are refused. An agent without a shell can send base64 for files up to 256 KiB instead.

Canvas checks the extension and contents for TXT, MD, CSV, PDF, DOCX, XLSX, GLB, MP4, M4V, MOV, WEBM, MP3, M4A, WAV, OGG, OPUS, FLAC, PNG, JPG, GIF, WEBP, AVIF and SVG. Images become image cards; everything else keeps its original as a file card. The board must stay within 64 MiB and 512 stored originals for an agent to upload; image cards do not count towards that limit. Viewers and commenters cannot upload. Uploading does not authorize extraction or accept a draft.

On a shared board, an `edit` grant lets the signed-in human and agents they sponsor edit alongside the owner. A new pen stroke or text note from the workbench appends to the current board even if another edit just landed. Changing or erasing an existing annotation still checks the board revision. A conflicting Markdown edit keeps your draft beside the committed text until you choose one; a stale drag refreshes the board instead of moving the card again.

On the Box, `canvas_add_node` and `canvas_update_node` require a UUID `requestId`. Reuse it if the response is lost. The same writer on the same board gets the original result, even if the card has since changed. An update also requires the card's last observed `expectedContentRevision`. A new edit needs a new ID. A browser upload uses the `Idempotency-Key` header for the same purpose: its file bytes, card and import job commit together.

Shared-board streams resume from `Last-Event-ID`; polling uses the same checkpoint with `since`. Up to 128 missed commits replay as ordered board invalidations, followed by the current authorized snapshot. The stream never sends raw journal receipts. An unknown checkpoint or changed access falls back to a fresh snapshot, or denies access if the reader lost the board.

History starts when the person first gains access to the board. An overlapping grant or a change of role keeps that history. Removing the last covering grant ends it for both the person and their agents. Sharing again gives them the current board, not old changes, retry results or saved snapshots. A stream opened under the earlier grant closes even if access has already been restored. Removing the person’s last grant anywhere also invalidates all their agents. Sharing again requires a new agent connection.

On the Box, Undo, Redo and restoring a named snapshot are new writes checked against the observed board revision. They survive a server restart. They restore cards, links and annotations, not file transfers, agent consent or validation records. A restore that crosses a board change without an inverse is refused rather than partially applied. Local snapshots and Undo keep their existing behavior.

To investigate a board edit, query `board_changes` in the Box's `canvas.db` read-only by `board_id` and UTC `committed_at`. It records successful operations and their before/after revisions. For refused board-revision checks, use `sudo journalctl --utc -u 'amp-box-deploy-*-svc-web.service' --since '<UTC start>' --until '<UTC end>' --grep='\[board-conflict\]'` on the Box. Each entry contains the board, operation, request ID, actor kind and hashed subject, HTTP status, and expected and actual revisions, not card text. These entries rotate with the system journal. A click that never sent a request leaves no server record.

Each Box tab opens its own board and remembers its camera for that board across reloads. Open a second tab to browse another board without moving the first. Sending someone a board URL does not share it.

Create and open a board. Drop a file (nonempty, up to 20 MiB) to attach the original, then pin its card. The agent reads that board's pinned-context resource. Choosing **Ask agent to import** grants only the requesting human's sponsored agents access to the original bytes for that pending import attempt. An existing request without a recorded sponsor must be cancelled and requested again. The agent can list its requested jobs, read the card's attachment in chunks, submit extracted Markdown for review or report that extraction was unavailable. The owner reviews and commits the result. The agent can also read the open layout and add or edit a Markdown card. Writes take the expected board ID so navigation does not silently retarget an agent.

Hosted routes are explicitly enabled. Local path reads/writes, local file nodes and watches, command execution, artifact builds, WebView and the full local MCP surface are not exposed. Sponsored editors use `canvas_edit_board` for board commands; structure and geometry writes take the observed board revision. A cross-board edit needs edit access to every board it changes. Deleting a shared card does not disclose private boards that link to it.

Boards and original upload bytes live in `$AMP_DEPLOYMENT_DATA_DIRECTORY/.pmx-canvas/canvas.db`. Box grants and connections live in `grants.sqlite`, issuer credentials in `oauth.sqlite`. Disk survives restarts and redeploys, not Box deletion. Start with disposable data until recovery has been checked.

Before relying on the Box, take a known file through upload, owner consent, agent read, attributed edit, browser reconnect, token revocation and a full Box stop/start. Compare downloaded bytes and saved edits. Measure actual remote round trips for a named workload (file size, board size, network, repeated samples), separately from local checks. Record what worked in real daily use before expanding the pilot.

## Share a board with a named guest

On a trusted Box terminal, run `./box-runtime/bun box-runtime/grants.ts` with one of these arguments:

| Arguments | Result |
|---|---|
| `grant <principal-id> board:<id> read` | Set access to one board. Use its `board` URL parameter, not its title. |
| `grant <principal-id> canvas comment` | Set access to every board, including boards created later. |
| `check <principal-id> board:<id>` | Print effective `read`, `comment`, `edit`, or `none` for that target. |
| `list` | List the configured subjects, scopes and grants. |
| `revoke <principal-id> board:<id>` or `revoke <principal-id> canvas` | Remove only that scope. |

Both scopes accept `read`, `comment`, or `edit`. Repeating a grant replaces the level on that scope; when scopes overlap the stronger level wins. Revoking a per-board grant does not cancel a covering canvas grant. No link, folder or board name grants access. Use the guest’s own provider ID: an Amp subject, `github:<numeric ID>` or `oidc:<exact issuer>#<sub>`. The guest and owner may use different providers.

Send the guest `/?board=<id>` on the deployment after setting their grant. Sharing publishes the **whole board**, including the README, uploaded attachments, and future human or agent edits. A link to another board does not share that board. Unreadable targets show as **Locked board**, without their names. Revocation stops further reads and live updates; it cannot recall a download.

Everyone opens the same board. Open **Comments** in the top bar (under **⋯** on a narrow screen) to read the discussion. Close the panel to return to the same spot. Commenters, editors and owners can post and reply. Viewers and commenters can navigate and export the board, but cannot edit its cards. Board and card pins are personal; a guest’s Amp connection reads their brief, not the owner's. Removing the last grant covering a board removes that agent’s access to it too.

Comments and private pins live with the board in `canvas.db`. A content restore must never restore old grants; re-grant deliberately on a fresh deployment.

## Storage health

Monitor both the HTTP status and the JSON from `GET /health`. At 1 GiB or less available to the service on the database volume, `warning: "low-disk-space"` gives advance notice while writes can still succeed. The hosted process checks at startup and every minute and logs a new warning when the condition changes. Check capacity before making a local snapshot: it needs room for another copy of the database.

No available blocks (`disk-full`), an unreadable capacity probe (`storage-unavailable`) or a failed SQLite journal write (`persistence: "degraded"`) returns 503. After fixing storage, retry the failed edit with its original request ID. A new journal commit clears the write failure. Reading an old receipt cannot clear it. These checks do not verify backups.

## Restore drill before storing valuable data

1. On a disposable deployment, record the board IDs, a saved edit and the SHA-256 of an uploaded original. Authorize a disposable client. The tool snapshots committed writes including the SQLite WAL. Pause writes and gracefully stop the web service first if pending saves must be included.
2. From the release directory run `./box-runtime/bun box-runtime/recovery.ts backup "$AMP_DEPLOYMENT_DATA_DIRECTORY" "$AMP_DEPLOYMENT_DATA_DIRECTORY/backups"`. Use only the printed bundle. It contains `canvas.db` and `manifest.json`, excludes operator stores, removes backup settings and queued steering, and cancels pending import consent. Never copy a raw database or an unfinished `.canvas-*` directory.
3. Transfer both files to owner-controlled, encrypted storage **off the Box**. Use `amp boxes cp --deployment <deployment> <namespace>/<box>:<bundle>/<file> <local-file>` for each. Compare the database SHA-256 against the value printed at backup and keep that value with the deployed commit separately. A manifest alone cannot authenticate the files. Schedule transfer and retention separately and keep a pre-migration copy before each upgrade.
4. Disconnect the client **after** backup and check it gets 401. Bring the off-Box bundle to a separate, stopped test deployment at the same commit. Run `./box-runtime/bun box-runtime/recovery.ts restore <bundle> <new-data-directory>` with a target that does not exist. Restore checks the checksum, SQLite integrity, attachment bytes and absence of live instructions before installing anything. Keep the live deployment untouched.
5. Use the restored directory as the fresh deployment's data root for both services. If the platform has already allocated an empty root, put only the recovered `.pmx-canvas` directory there before first start. Never merge with an initialized workspace or copy grants, issuer records, secrets or SQLite sidecars. Set a new session secret and start both services. Sign in, check the edit and hash the downloaded original. The revoked token must still get 401 at `/mcp` and a new connection must read pins. Record results without tokens. A restart or same-disk restore does not pass the off-Box drill.
