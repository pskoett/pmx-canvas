# PMX Canvas

Boards open in Daylight in both the Pi app and the Coding pane. The full app hides Pi navigation. Click the PMX logo to bring back the header and Ctrl+K, or click again to hide them. Coding keeps its tabs and chat. Standalone Canvas keeps its own theme.

Open a local board inside Pi and edit it with other people. Bun owns the board and interactive card answers in `canvas.db`. Roam stores the link, personal bookmarks, session pins and selection, comments and votes. Each link has its own review state, even when two sessions open the same board. **Read lets Pi search all visible cards.** Pins and selection highlight context, they do not limit access.

## Install the local package

Tested with the PMX Canvas 0.15.1 checkout plus this integration, Node 26.15.1 and `@earendil-works/pi-roam@1.12.0`. Run the Pi server on the same machine as the local PMX daemon. Set `PMX_CANVAS_PORT` in Pi's environment if the daemon uses a port other than 4313. Keep that port pointed at the same workspace. With both servers running, from the Canvas checkout:

```sh
bun run build:roam
dest=$(mktemp -d)
archive=$(npm pack ./plugins/pi-roam --silent --pack-destination "$dest")
tar -xzf "$dest/$archive" -C "$dest"
pi-roam plugin install "$dest/package"
pi-roam plugin list
```

Keep the unpacked folder as Pi's plugin source. For an isolated Pi, start `pi-roam --dir /path/to/new-pi` and pass that same `--dir` to each Pi command. The plugin name is `pskoett.pmx`. Once published, the registry syntax is `pi-roam plugin install npm:pmx-canvas-roam@0.1.0`. The local package does not require publication.

For multiplayer card apps, build the daemon from the same checkout with `bun run build`. Start both the daemon and Pi server with the same private `PMX_ROAM_SECRET`, for example by running `export PMX_ROAM_SECRET="$(openssl rand -hex 32)"` before starting them from one shell. This signs the board, individual, permission and action. Never give the secret to a browser, agent or untrusted shell. Other plugin features do not need the secret.

## Try it with two people

1. In a private session, press Ctrl+K and choose **Switch app… → PMX Canvas**. As the owner, select a board or choose **Create board**, then **Open**. Review the projected cards before granting access. Existing session members can already see the board according to their roles.
2. Choose **Chat** and ask Pi to add a Markdown checklist and a Mermaid flowchart to the session's PMX board. Drag, resize, connect and group cards, add annotations, or edit a work card. Fit changes your view. The owner’s Undo and Redo act on the whole linked board, including other people's changes.
3. Pin a card using **Add to context**, or select cards and choose **Share selection with Pi**. Ask Pi to read the pins or selection. The tools return titles and up to 700 characters per card, not attachments or chart specifications. Standalone pins stay separate.
4. Choose **Share** in the Canvas toolbar to manage native Pi grants. A Viewer can look around. A Participant can also comment and vote under **Review**. An Editor can change cards and share context. The owner can undo and redo from **Review → Board history**. Close the panel with **Close** or Escape while it has focus. Remove grants at their source to revoke access, including any inherited workspace access.
5. Open a different board in a second session. A board mention opens its thing. The agent must belong to the original session. Tools use the thing ID from `pi__things__workspace__things` (kind `pskoett__pmx__board`), then `pskoett__pmx__board__add`, `pskoett__pmx__board__pinned` or `pskoett__pmx__board__selection`.

### Invite someone to just this board

Use **Share → Create link** on the board itself. In Roam 1.12.0 a fresh guest who joins this invitation sees the board inside Coding. A session invitation instead opens the session and can give access beyond the board. The host chooses the app: its [invite handler](https://github.com/earendil-works/pi/blob/main/apps/roam/plugins/sign-in/invite.ts) returns a workspace or thing path without an app or view.

For the full PMX app, use **Share → Copy board link**. This points to the exact board with `?app=pskoett.pmx.canvas`. It grants no access. New guests need to join the invitation first. If the board extends past the Coding sidebar, choose **Fit canvas**.

Removing the last grant hides the board immediately. A signed-in guest sees **Not available**. Revoking the invitation with **Also revoke access** can sign out a guest whose only sign-in came from that invitation. Revoking just the link stops future joins.

## Work beside chat

In the full app, **Chat** opens Roam’s main session transcript next to the board or over it on small screens. Roam supplies the composer and model picker. Session Read lets you see the conversation and Send lets you write. A board grant alone gives neither. Projects without a session and hosts without the transcript plugin show the board without Chat.

In Coding, choose **Add a view → PMX Canvas**. In **Review**, paste a conversation excerpt and choose **Make card**. To send a direction instead, select a card, enter the direction and choose **Steer Pi with card**. This submits the direction and IDs to the current conversation, never form values. A model must be configured to answer. **Pin for me** saves a personal bookmark. **Add to context** changes the session’s shared pins. Review also opens native HTML widgets from the current session in Pi’s own sandbox, under their own permissions.

Pi can `search` by text or card ID, `revise` the same card at its observed revision, `connect`, `group`, `arrange` and announce `intent`. Search marks clipped results with `truncated`. Read by card ID for up to 100,000 characters instead of a 700-character preview. Edit longer documents in Canvas. Add, group and connect require a `requestId`. Reuse it for retries. After a conflict, read again. A board mention expands the explicitly shared selection. Use the selected card action for a specific card. Agent activity is per session.

## Make a reusable app

Ask Pi to add an HTML card containing just one definition:

```html
<script type="application/pmx+json">{"version":1,"key":"launch","scope":"sealed","prompt":"Ready?","options":["Wait","Ready"]}</script>
```

Use `poll` for public totals, `personal` for one private answer per person, `sealed` for totals released and closed by the facilitator, or `shared` for one value and its last 20 changes. Replace `options` with `"max":100` for a slider. Presence counts people viewing the card. Changing the prompt or version keeps answers. Change the key for a new round. **Reuse without answers** gives you the definition to paste into a new card on another board. Answers stay with the original board and card.

Shared values span hosts. Sealed ballots are separate for Roam, hosted and standalone Canvas, so a local owner cannot reveal another host’s votes. Standalone Canvas is one trusted local identity. Hosts and database administrators are trusted.

Interactive cards and groups containing them cannot move between boards. Use **Reuse without answers** instead. Ordinary MCP App hosts can display the board but cannot submit interactive answers.

### Compose a new interaction

Use one object from [examples.json](examples.json) inside the tag above. The pilot simulator, priority matrix and blind check-in are data, not registered app types. To try another calculation, add `{"label":"After $100 costs","formula":["trials","rate","*",100,"/","price","*",100,"-"]}` to the simulator’s `outputs`, increment `version` and ask Pi to `revise` the same card. At 80 trials, 25% conversion and $38 per order this shows $660 after costs.

- `scope: "compose"` lays out 1–24 uniquely keyed `fields` in 1–4 `columns`. Each field takes a prompt, scope and either 2–16 choices or a slider maximum of 1–100. Changing one field checks its own revision. Different users can edit different fields without overwriting each other.
- Each of up to 24 `outputs` has a label and a postfix formula of up to 64 tokens. Push numbers or shared field keys, then combine the last two numbers with `+`, `-`, `*`, `/`, `min` or `max`. Choices start at zero. Missing inputs and division by zero show **Unset**. No script runs. Calculations cannot read personal, sealed or poll fields.
- The board, card, app key, field key, scope and value domain identify saved answers. Rearranging fields or changing a formula preserves compatible values. The card lists recently used definition versions and the previous 20 shared values per field. This is not source control: use board Undo to restore a definition. Presence counts distinct connected identities on this host, expiring after five seconds without a watch.
- In the Coding side pane, **Review with agent** previews a server-generated snapshot. **Send to Pi** adds only shared input values, calculated results and a native card mention to this conversation. Pi rechecks the board grant and card visibility when expanding a mention. Standalone and hosted workbenches use the addressed agent composer where enabled. No answer is sent automatically.

For a live digest, use `{"version":1,"scope":"digest","prompt":"Latest decision"}` inside the same tag. Connect **from the digest** to local notes or tasks. It shows their titles, revisions and first 500 characters from the current view. Pi can refresh the sources with `revise`. The digest stores no copied text and does not run a model automatically.

## Sharing limits

Use a dedicated local daemon and trusted Pi installation. The plugin limits its own tools and workbench. It cannot restrict a shell, a separate MCP connection or direct access to the daemon. Do not give guests those capabilities. Revoking access cannot recall content already delivered.

The guest view includes authored Markdown documents, work cards, diffs, Mermaid, embedded raster images, charts, JSON Render, sandboxed HTML, groups, local connections and annotations. Review authored content for secrets. A sandboxed HTML card can include `<button data-pmx-vote>Vote</button>` to show the shared tally. Voting requires confirmation outside the card. The bridge does not persist form fields or share arbitrary application state.

Select a card and open **Review**. Participants and editors can save one private response per card, change it, or clear it and choose **Withdraw**. A card can display the live count with `<span data-pmx-responses></span>`. Only the author can retrieve their response through Pi. The owner, other people, the card and agent tools do not receive the text. The trusted Pi server stores it locally, so do not use it for secrets. Comments are public to the board.

Editors can delete local cards or choose **Group menu → Ungroup** to keep the children. This requires a daemon built from this checkout with `remove-local`. Older servers refuse the operation. Deletion clears the linked review, which Canvas Undo does not restore. Use standalone Canvas for workspace files, uploads, traces, live task mirrors, wiki links, cross-board connections and protected cards or groups. Roam search stays on the linked board. Stale content saves keep the local draft. Copy it before reopening the changed card. Geometry changes do not merge competing moves.

## Development

Run `bun run check:roam` at the repository root with Node 26.15.1. It installs the plugin's own dependencies, checks types and the Pi manifest, and tests the unpacked npm package with two real workers, a scripted model and a disposable HTTP fixture. For interactive development, run `bun run build:roam`, install the plugin directory as a Pi source, then run `pi-roam apply` after edits.
