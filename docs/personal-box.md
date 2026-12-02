# Personal Box pilot

One owner, one Bun process and one SQLite workspace. This edition starts empty. It never mounts your checkout or syncs a local board. The local CLI, SDK, stdio MCP, file watchers and static export do not use this deployment.

**Agent access in this pilot.** The instructions below describe today's interim paths: manual bearer writer tokens, one-time claim codes and device-pairing token files. The [planned hosted OAuth MCP connection](product-vision-2026-09.md#start-an-agent-from-the-board) will replace all three for board-started agents and direct MCP clients. Each person will authorize their own client. The Box will enforce that person's current board and workspace grants, role and agent switch on every call. The owner will manage grants, switch agent access on or off per person, and revoke individual OAuth connections in **Settings → Access**.

### Connect from a shared board link (OAuth runtime, not deployed)

Open the shared link and sign in with the account that received access. Choose **Connect your agent** in the top bar. Choose **Connect in Amp** and send the setup prompt, or choose **Claude Code**, copy the setup command, and authenticate from `/mcp`. Return to the board after consent. If agents are disabled, request agent access there without changing your board role. No sender credentials or separate setup link are needed.

You can also give the link to a connected agent directly. The `board` query parameter is the `boardId` for `canvas_get_layout`. A client fetching a board link without cookies or an HTML Accept header receives the public MCP address and that same ID, not board data. A personal OAuth connection works across the boards you can currently access. Creating or joining a task is optional.

To send a private task, select cards, choose **Start agent** and enter the instruction. Open the Amp handoff in your account or copy it to Claude Code. The handoff contains a reference, not the instruction or an access token. Only the chosen personal connection can retrieve it. Local Canvas still uses the local launcher.

Reading or editing a named card marks it on the board, whether the agent arrived directly or through a handoff. Board collaborators see activity and receipts, not private instructions or steering. The person using the agent can steer it from the board composer. **Queued for next turn** does not wake an idle client. Ending the activity closes that session, not the reusable OAuth connection. Disconnect the client in Settings → Access to stop future calls.

## Set up the deployment

Deploy only to a **personal Box**. Check the owner namespace with `amp boxes show <namespace>/<box>` before deploying. On a workspace Box, members can run live threads against the machine and read operator data directly; the workbench login does not protect that access.

Deploy from the approved `main` commit using `.amp/box.yaml`. The URL must be reachable without an Amp browser session for remote MCP clients. Do not deploy with `--private`. PMX checks data requests itself. Before credentials are configured `/health` returns `configured: false` and the app returns 503.

**Sign in with Amp (default).** Register a server-side Sign in with Amp client with callback `<deployment origin>/auth/callback`. Set `AMP_OAUTH_CLIENT_ID`, `AMP_OAUTH_CLIENT_SECRET`, `PMX_OWNER_ID` (the owner's stable Amp subject, not an email or workspace ID), and `APP_SESSION_SECRET` (at least 32 random characters). Existing Amp deployments need no changes.

**Use another OpenID Connect provider.** Register a confidential web client with the same callback, authorization code flow, `openid` scope and S256 PKCE. Set `PMX_OIDC_ISSUER` to the exact HTTPS issuer, including any realm path, not the discovery document URL. Set `PMX_OIDC_CLIENT_ID`, `PMX_OIDC_CLIENT_SECRET`, and `APP_SESSION_SECRET`. PMX uses `client_secret_basic` if advertised or if discovery omits the authentication methods; otherwise it uses `client_secret_post` if advertised. Configure the client for that method and RS256 or ES256 ID tokens. Optionally set `PMX_OIDC_USERINFO=true` to require a bearer-authenticated UserInfo response whose `sub` matches the signed token. PMX does not use email for authorization.

For OIDC, use `oidc:<exact issuer>#<sub>` for `PMX_OWNER_ID`, guest grants and writer sponsors. For example, issuer `https://login.example/realms/work` and subject `a72c` give `oidc:https://login.example/realms/work#a72c`. Obtain the subject for **this client** from the provider. Amp keeps its existing bare subject IDs. Switching issuers does not transfer grants or writer tokens: grant the new IDs deliberately and revoke or reissue old tokens. Old records are still present if you switch back.

Redeploy after changing settings. Any `PMX_OIDC_` setting selects OIDC; incomplete configuration does not fall back to Amp. `/health` reports whether credentials are configured, not whether discovery or sign-in succeeded. The eight-hour browser session stores no provider tokens. A same-origin `POST /auth/logout` clears the browser cookies, not the provider session. Rotate the session secret and redeploy to invalidate all browser sessions.

On a board, choose **Share → Copy invite link** to invite one viewer for that board. On Home, **Share** applies to **All boards**, including future boards. Send the link privately: the first other person to sign in with it gets that role. Each link works once and expires in 7 days by default (1 and 30 days are also available). Under **Settings → Access**, the owner can see who joined, revoke an unused link, change a role or remove it. Expiring or revoking a link does not remove someone who already joined. Removing a board role leaves any covering All boards role in place.

Agent access is off for a new invitee unless the owner checks **Allow agents** under **Link options**. It applies to the person across their boards. Another invite does not change an existing collaborator's agent setting. Under **People**, disabling agents invalidates that person's tokens; enabling agents again requires a new connection. Existing grants from before this feature keep agent access.

From an accessible board, choose **Share → Request access** to request a higher board role, agent access, or both. The owner can deny the request or approve some or all of it in **Requests**. The requester sees the decision under **Request access**. Approval never grants access to a different board.

Under **Connect your agent**, copy one line into an agent that can make HTTP requests. Open the approval link it returns, compare the code and check the agent name and board roles before approving. The agent receives its own credential and uses your current board access. It cannot manage sharing. You or the owner can revoke it under **Access**. The next `/mcp` request with that credential returns 401. Local workbenches have no hosted controls.

The one-line URL returns setup instructions, not a credential. The agent POSTs its name, sends only `verification_uri` and the matching code to the person, and polls `POST /agent/token` with its private `device_code`. Approval needs the same signed-in account and a same-origin browser POST. After approval the poll returns `mcp_url` and `access_token` once. The agent should save the token as a secret and configure a Streamable HTTP client, never paste it into chat. This is a device-style handshake for HTTP-capable agents, not automatic OAuth discovery. Start and approval links each last ten minutes; refresh Access for a fresh start link. Restarting the Box clears pending handshakes.

**After deploying**, use two separate browser profiles and disposable boards. As owner, create one-board and all-board invitations at each role. In the second account redeem each, confirm the visible board list and try a read, comment and edit. Remove each grant before the next case. Confirm used, expired and revoked links cannot join. Paste the connection line to your normal agent, approve in the second profile, and call `canvas_list_boards` and `canvas_get_layout` on an allowed and a private board. Verify the owner sees the join and agent, the collaborator sees only their own agents, grant removal closes the board stream and denies MCP, and token revocation returns 401. Repeat with the configured production identity provider; do not log links, codes or tokens.

Also invite a viewer without agents. Confirm they cannot connect until approved. Deny a request, then approve a second request with a lower role than requested. Disable agents under People and check the existing token returns 401, even after agent access is re-enabled. Check the human can still use the board.

For manual setup, use **Settings → Access → Agents**. Choose **Acts as**, name the agent, then choose **Create token**. Copy it to your agent’s secret store before closing the dialog. Alternatively, on the owner's trusted terminal, issue a separate credential for each agent. Capture stdout directly in a protected file or secret manager; never paste it in a thread or commit it.

```sh
umask 077
amp boxes exec <namespace>/<box> --deployment <deployment> --as-app -- ./box-runtime/bun box-runtime/writers.ts issue <writer-name> <sponsor-id> > writer.token
```

Configure the agent for **Streamable HTTP** at `<deployment origin>/mcp`, sending `Authorization: Bearer <token>` on every request. Call `canvas_list_boards` to get the IDs, names and effective permissions of the sponsor's accessible boards. The owner and whole-canvas grant holders see every board. Other sponsors see only their granted boards.

Pass `boardId` to read tools such as `canvas_get_layout`, and `expectedBoardId` to writes such as `canvas_comment` and `canvas_edit_board`. Read resources at `canvas://boards/{boardId}/pinned-context`, `canvas://boards/{boardId}/history`, or, with edit permission, `canvas://boards/{boardId}/snapshots`. Each call checks the sponsor's permission on its target. There is no default board and calls do not change the board open in a browser.

To pin the connection to one board, keep using `<deployment origin>/mcp?board=<board-id>` with the `board` value from its browser URL. Existing calls and short resource URIs such as `canvas://pinned-context` still work there. A board ID selects a target; it is not a credential or a permission grant.

Revoke with the same command using `revoke <writer-name>` instead of `issue`, without the output redirection. Revocation applies to subsequent requests immediately and leaves other writers connected. Reissue only after revoking the old name. Browser sessions cannot authenticate MCP and writer tokens cannot authenticate the workbench, event stream or byte-download URLs.

## Use and check the pilot

Tokens issued before sponsor binding have no verified sponsor and stop authenticating. Revoke and reissue them from the trusted Box terminal rather than treating an unbound credential as the owner.

On a shared board, an `edit` grant lets the signed-in human and agents they sponsor edit alongside the owner. Stale edits are rejected rather than merged. A conflicting Markdown edit keeps your draft beside the committed text until you choose one; a stale drag refreshes the board instead of moving the card again.

On the Box, `canvas_add_node` and `canvas_update_node` require a UUID `requestId`. Reuse it if the response is lost. The same writer on the same board gets the original result, even if the card has since changed. An update also requires the card's last observed `expectedContentRevision`. A new edit needs a new ID. A browser upload uses the `Idempotency-Key` header for the same purpose: its file bytes, card and import job commit together.

Shared-board streams resume from `Last-Event-ID`; polling uses the same checkpoint with `since`. Up to 128 missed commits replay as ordered board invalidations, followed by the current authorized snapshot. The stream never sends raw journal receipts. An unknown checkpoint or changed access falls back to a fresh snapshot, or denies access if the reader lost the board.

History starts when the person first gains access to the board. An overlapping grant or a change of role keeps that history. Removing the last covering grant ends it for both the person and their agents. Sharing again gives them the current board, not old changes, retry results or saved snapshots. A stream opened under the earlier grant closes even if access has already been restored. Removing the person’s last grant anywhere also invalidates all their agents. Sharing again requires a new agent connection.

On the Box, Undo, Redo and restoring a named snapshot are new writes checked against the observed board revision. They survive a server restart. They restore cards, links and annotations, not file transfers, agent consent or validation records. A restore that crosses a board change without an inverse is refused rather than partially applied. Local snapshots and Undo keep their existing behavior.

Each Box tab opens its own board and remembers its camera for that board across reloads. Open a second tab to browse another board without moving the first. Sending someone a board URL does not share it.

Create and open a board. Drop a file (nonempty, up to 20 MiB) to attach the original, then pin its card. The agent reads that board's pinned-context resource. Choosing **Ask agent to import** grants only the requesting human's sponsored agents access to the original bytes for that pending import attempt. An existing request without a recorded sponsor must be cancelled and requested again. The agent can list its requested jobs, read the card's attachment in chunks, submit extracted Markdown for review or report that extraction was unavailable. The owner reviews and commits the result. The agent can also read the open layout and add or edit a Markdown card. Writes take the expected board ID so navigation does not silently retarget an agent.

Hosted routes are explicitly enabled. Local path reads/writes, local file nodes and watches, command execution, artifact builds, WebView and the full local MCP surface are not exposed. Sponsored editors use `canvas_edit_board` for board commands; structure and geometry writes take the observed board revision. A cross-board edit needs edit access to every board it changes. Deleting a shared card does not disclose private boards that link to it.

Boards and original upload bytes live in `$AMP_DEPLOYMENT_DATA_DIRECTORY/.pmx-canvas/canvas.db`; writer token hashes live in `writers.sqlite` beside `.pmx-canvas`. Disk survives restarts and redeploys, not Box deletion. Start with disposable data until recovery has been checked.

Before relying on the Box, take a known file through upload, owner consent, agent read, attributed edit, browser reconnect, token revocation and a full Box stop/start. Compare downloaded bytes and saved edits. Measure actual remote round trips for a named workload (file size, board size, network, repeated samples), separately from local checks. Record what worked in real daily use before expanding the pilot.

## Share a board with a named guest

From the same trusted Box terminal used for `writers.ts`, run `./box-runtime/bun box-runtime/grants.ts` with one of these arguments:

| Arguments | Result |
|---|---|
| `grant <principal-id> board:<id> read` | Set access to one board. Use its `board` URL parameter, not its title. |
| `grant <principal-id> canvas comment` | Set access to every board, including boards created later. |
| `check <principal-id> board:<id>` | Print effective `read`, `comment`, `edit`, or `none` for that target. |
| `list` | List the configured subjects, scopes and grants. |
| `revoke <principal-id> board:<id>` or `revoke <principal-id> canvas` | Remove only that scope. |

Both scopes accept `read`, `comment`, or `edit`. Repeating a grant replaces the level on that scope; when scopes overlap the stronger level wins. Revoking a per-board grant does not cancel a covering canvas grant. No link, folder or board name grants access. Use the same principal ID format as `PMX_OWNER_ID`, not a display name or email.

Send the guest `/?board=<id>` on the deployment after setting their grant. Sharing publishes the **whole board**, including the README, uploaded attachments, and future human or agent edits. A link to another board does not share that board. Unreadable targets show as **Locked board**, without their names. Revocation stops further reads and live updates; it cannot recall a download.

Everyone who can read the board sees every comment and reply. A comment grant allows posting to the owner or replying, not editing ordinary cards. The owner can open **View board comments** in the board switcher. Board and card pins are personal; a guest agent reading pinned context gets its sponsor’s brief, not the owner's. Issue a separate writer token naming that guest as sponsor. Removing the last grant covering a board removes that agent’s access to it too.

Comments and private pins live with the board in `canvas.db`. Grants live in `grants.sqlite` beside `writers.sqlite`, not in `canvas.db`. A content restore must never restore old grants; re-grant deliberately on a fresh deployment.

For an in-place rollback to an older `canvas.db`, stop the service and revoke all board and canvas grants before replacing the database. After recovery, grant access again against the restored board heads. Sequence numbers alone cannot establish that two copies of a board have the same history.

## Start agents on a Box

Anyone with access to a board can start an Amp agent on it: **Start agent** in the workbench
selection bar, or the **Agents** form on the shared view, which uses that person's pinned cards.
The agent always runs on the Amp account of the person who starts it. The Box opens
ampcode.com's composer with the task prefilled, and that person sends it from their own
session. The Box never holds an Amp credential, and the owner's account is never used for a guest.

The prompt carries a single-use code that expires after 15 minutes. The agent exchanges it once
at `POST /agent/claim` for a writer token sponsored by the person who started it, so every MCP
call is checked against that person's current grant: a viewer's agent can only read, and removing
their grant stops it. Revoke the token like any other agent token. The **Agents** list on the
board shows each agent's label, who started it, and whether it has connected. That list is kept
in memory and clears when the Box restarts; the tokens do not. There are no owner-sponsored agents.

**Steering.** Only the person who started an agent can steer it, because steering spends their Amp
account. Owners and editors use the workbench composer, which appears once one of their agents is
connected. Viewers and commenters use the **Steer** field beside each of their connected agents.
Steers are addressed to one agent; the Box refuses broadcasts and steers to someone else's agent.
The agent receives them with the `canvas_steering` MCP tool between steps and keeps waiting for up
to 10 minutes after its task. Later steers stay queued until its next turn in Amp.

## Restore drill before storing valuable data

1. Use disposable boards. Record their IDs, a known saved edit and the SHA-256 of an uploaded original. Issue a disposable writer token. Pause owner and agent writes, gracefully stop the canvas service so pending edits flush, and keep it stopped while copying. Do not copy a running `canvas.db` alone: recent commits may still be in the WAL.
2. Make a consistent snapshot of `.pmx-canvas/canvas.db` with SQLite `VACUUM INTO` to a new file. This captures all boards and uploaded bytes together. Transfer the snapshot to owner-controlled, encrypted storage **off the Box** using `amp boxes cp --deployment <deployment> <namespace>/<box>:<snapshot> <local-file>`. Compare its SHA-256 at both ends. Record the deployed commit alongside it. Repeat before each schema migration and retain that pre-migration copy: rolling back code does not roll back the database.
3. Revoke the disposable token **after** the snapshot. Restore from the off-Box file into an empty `.pmx-canvas/canvas.db` location in a separate, stopped, personal test deployment. Use the matching code version. Do not overwrite the live pilot, copy old WAL/SHM files, or restore `writers.sqlite` or deployment secrets from the snapshot. Keep the current credential store for an in-place recovery; for a fresh restore, start with an empty credential store and issue replacements.
4. Start the restored service. Sign in, reopen the recorded boards, check the edit, and download and hash the original. The token revoked after backup must return 401 at `/mcp`; a newly issued token must be able to read pins. Record the commit, backup checksum and results, never tokens. A Box restart, an on-Box copy or a checksum alone does not pass this drill.
