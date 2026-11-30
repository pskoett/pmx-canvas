# Personal Box pilot

One owner, one Bun process and one SQLite workspace. This edition starts empty. It never mounts your checkout or syncs a local board. The local CLI, SDK, stdio MCP, file watchers and static export do not use this deployment.

## Set up the deployment

Until Stage C, deploy only to a **personal Box**. Check the owner namespace with `amp boxes show <namespace>/<box>` before deploying. On a workspace Box, members can run live threads against the machine and read operator data directly; the workbench login does not protect that access.

Deploy from the approved `main` commit using `.amp/box.yaml`. The URL must be reachable without an Amp browser session for remote MCP clients. Do not deploy with `--private`. PMX checks data requests itself. Before credentials are configured `/health` returns `configured: false` and the app returns 503.

Register a server-side Sign in with Amp client with callback `<deployment origin>/auth/callback`. Set `AMP_OAUTH_CLIENT_ID`, `AMP_OAUTH_CLIENT_SECRET`, `PMX_OWNER_ID` (the owner's stable Amp subject, not an email or workspace ID), and `APP_SESSION_SECRET` (at least 32 random characters) on this deployment. Redeploy. Only the owner's verified subject receives an eight-hour browser session. Rotate the session secret and redeploy to invalidate sessions.

On the owner's trusted terminal, issue a separate credential for each agent. Capture stdout directly in a protected file or secret manager; never paste it in a thread or commit it.

```sh
umask 077
amp boxes exec <namespace>/<box> --deployment <deployment> --as-app -- ./box-runtime/bun box-runtime/writers.ts issue <writer-name> > writer.token
```

Configure the agent for **Streamable HTTP** at `<deployment origin>/mcp?board=<board-id>`, sending `Authorization: Bearer <token>` on every request. Copy the `board` value from the open board's URL. The endpoint targets that board even when you navigate elsewhere. The board ID selects a target; it is not a credential or a permission grant. Revoke with the same command using `revoke <writer-name>` instead of `issue`, without the output redirection. Revocation applies to subsequent requests immediately and leaves other writers connected. Reissue only after revoking the old name. Browser sessions cannot authenticate MCP and writer tokens cannot authenticate the workbench, event stream or byte-download URLs.

## Use and check the pilot

Until Stage D, **one writer edits at a time, including the owner**. Hand the board to one named agent, wait for it to finish, then refresh and check its last edit before editing yourself or handing it to another agent. Separate tokens identify and revoke writers; they do not lock the board or prevent lost updates.

Each Box tab opens its own board and remembers its camera for that board across reloads. Open a second tab to browse another board without moving the first. Only the owner can sign in; sending someone a board URL does not share it.

Create and open a board. Drop a file (nonempty, up to 20 MiB) to attach the original, then pin its card. The agent reads `canvas://pinned-context`. Choosing **Ask agent to import** grants access to the original bytes for that import attempt. The agent can list import jobs, read the card's attachment in chunks, submit extracted Markdown for review or report that extraction was unavailable. The owner reviews and commits the result. The agent can also read the open layout and add or edit a Markdown card. Writes take the expected board ID so navigation does not silently retarget an agent.

Hosted routes are explicitly enabled. Local path reads/writes, local file nodes and watches, command execution, artifact builds, WebView and the full local MCP surface are not exposed. This is not a second-user or concurrent-editor pilot.

Boards and original upload bytes live in `$AMP_DEPLOYMENT_DATA_DIRECTORY/.pmx-canvas/canvas.db`; writer token hashes live in `writers.sqlite` beside `.pmx-canvas`. Disk survives restarts and redeploys, not Box deletion. Start with disposable data until recovery has been checked.

Before relying on the Box, take a known file through upload, owner consent, agent read, attributed edit, browser reconnect, token revocation and a full Box stop/start. Compare downloaded bytes and saved edits. Measure actual remote round trips for a named workload (file size, board size, network, repeated samples), separately from local checks. Record what worked in real daily use before expanding the pilot.

## Restore drill before storing valuable data

1. Use disposable boards. Record their IDs, a known saved edit and the SHA-256 of an uploaded original. Issue a disposable writer token. Pause owner and agent writes, gracefully stop the canvas service so pending edits flush, and keep it stopped while copying. Do not copy a running `canvas.db` alone: recent commits may still be in the WAL.
2. Make a consistent snapshot of `.pmx-canvas/canvas.db` with SQLite `VACUUM INTO` to a new file. This captures all boards and uploaded bytes together. Transfer the snapshot to owner-controlled, encrypted storage **off the Box** using `amp boxes cp --deployment <deployment> <namespace>/<box>:<snapshot> <local-file>`. Compare its SHA-256 at both ends. Record the deployed commit alongside it. Repeat before each schema migration and retain that pre-migration copy: rolling back code does not roll back the database.
3. Revoke the disposable token **after** the snapshot. Restore from the off-Box file into an empty `.pmx-canvas/canvas.db` location in a separate, stopped, personal test deployment. Use the matching code version. Do not overwrite the live pilot, copy old WAL/SHM files, or restore `writers.sqlite` or deployment secrets from the snapshot. Keep the current credential store for an in-place recovery; for a fresh restore, start with an empty credential store and issue replacements.
4. Start the restored service. Sign in, reopen the recorded boards, check the edit, and download and hash the original. The token revoked after backup must return 401 at `/mcp`; a newly issued token must be able to read pins. Record the commit, backup checksum and results, never tokens. A Box restart, an on-Box copy or a checksum alone does not pass this drill.
