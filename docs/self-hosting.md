# Optional: self-host PMX Canvas for sharing

**Start locally with `pmx-canvas`.** The default workbench runs offline without a login, domain or server setup. `pmx-canvas serve` without hosted settings also runs locally. Keep that listener private.

Follow this guide only if you want to share boards on your own domain. Run one Bun process and one SQLite workspace per data directory. Hosted mode requires sign-in and disables local-only operations.

## Share your first board with GitHub and Bun

You need a server with Git, Bun 1.4.4 or newer, OpenSSL and Caddy, a domain you control and a GitHub account. You don't need Amp. Use the same hostname throughout. Replace `canvas.example.org` below. Keep the reverse proxy disabled until the private checks pass.

**Do not expose npm `pmx-canvas@0.14.1`.** It accepts hosted flags but starts the local workbench without sign-in. Use the source CLI below, even if you already have a global install.

### 1. Build from a clean checkout

Run as the unprivileged account that will run Canvas. Use a private, persistent directory on local disk outside the checkout for the workspace.

```sh
git clone https://github.com/pskoett/pmx-canvas.git
cd pmx-canvas
bun install --frozen-lockfile && bun run build
```

### 2. Register GitHub and set the owner

[Create a dedicated GitHub OAuth App](https://github.com/settings/applications/new). Set **Homepage URL** to `https://canvas.example.org` and **Authorization callback URL** to `https://canvas.example.org/auth/callback`. Leave device flow off. Canvas requests no OAuth scopes. Copy the client ID and generate a client secret.

Look up the owner's numeric `id` at `https://api.github.com/users/USERNAME` or run `gh api user --jq .id` as that person. Verify the account. For ID `123456`, the owner is `github:123456`, never a handle or email.

Create `canvas.env` once in the checkout. This command refuses to overwrite an existing file. Edit it privately to replace the domain, client ID, client secret and owner. Keep the generated session secret across restarts. Leave `AMP_OAUTH_*`, `PMX_OIDC_*` and `PMX_DUAL_LOGIN` unset.

```sh
(
  set -euC
  umask 077
  secret=$(openssl rand -hex 32)
  cat >canvas.env <<EOF
PMX_CANVAS_PUBLIC_URL=https://canvas.example.org
PMX_GITHUB_CLIENT_ID=your-client-id
PMX_GITHUB_CLIENT_SECRET=your-client-secret
PMX_OWNER_ID=github:123456
APP_SESSION_SECRET=$secret
EOF
)
```

### 3. Start privately and verify sign-in

```sh
bun --env-file=canvas.env src/cli/index.ts serve \
  --data-dir "$HOME/pmx-data/live" --host 127.0.0.1 --port 4313
```

Look for `login: GitHub`. Leave it running. In a second terminal in the same checkout, check the signed-out routes without following redirects or printing OAuth state:

```sh
bun --env-file=canvas.env -e '
  const get = path => fetch("http://127.0.0.1:4313" + path, {redirect: "manual"});
  const home = await get("/");
  const login = await get("/auth/signin");
  const boards = await get("/api/canvas/boards");
  if (home.status !== 303 || home.headers.get("location") !== "/auth/signin" ||
      login.status !== 303 || boards.status !== 401) throw Error("Keep the proxy disabled");
  const target = new URL(login.headers.get("location"));
  if (target.origin + target.pathname !== "https://github.com/login/oauth/authorize" ||
      target.searchParams.get("client_id") !== process.env.PMX_GITHUB_CLIENT_ID ||
      target.searchParams.get("redirect_uri") !== process.env.PMX_CANVAS_PUBLIC_URL + "/auth/callback")
    throw Error("Check GitHub client and callback");
  console.log("Canvas redirects to GitHub and rejects signed-out board requests.");
'
```

**Stop if any check fails.** A `200` workbench at `/` or a `404` at `/auth/signin` indicates the wrong server. A healthy `/health` alone does not prove sign-in is required. These checks verify the redirect, not the client secret or a completed login.

### 4. Enable HTTPS and invite one teammate

Point DNS at the server. Allow public traffic to Caddy on ports 80 and 443 only for this site. Keep 4313 private. Add this site to the Caddyfile on the same host and reload Caddy:

```caddyfile
canvas.example.org {
	reverse_proxy 127.0.0.1:4313 {
		flush_interval -1
	}
}
```

1. Open `https://canvas.example.org` in a private browser window. Complete GitHub sign-in as the owner. On Home, choose **New board**, name it and choose **Create**. If owner controls are missing, check the numeric ID and signed-in account.
2. Open that board and choose **Share → Can view → Copy invite link**. Choose **Can comment** or **Can edit** only if needed. Sharing from Home covers all boards, including future ones. Keep **Allow agents** off for this first invite.
3. Send the link privately. The first other account to claim it gets the role. The link expires after seven days by default. Ask your teammate to sign in with GitHub, open the board and bookmark its URL. Have them reopen that URL with the same account and check the role you chose. A viewer can read but cannot edit. They need no local install. Nobody else can use the invite; its expiry does not remove access.

Keep the same working directory, environment and data path when you put the process under a supervisor. To install a newer revision, follow [Upgrade and roll back](#upgrade-and-roll-back). If a team will use this server, [add a second admin](#add-admins-and-replace-the-owner) next.

## Add admins and replace the owner

Each server has one owner, set by `PMX_OWNER_ID`. For a team, make at least one other person an admin so access does not depend on the owner. Invite them first, because an admin needs a role on at least one board. Then, as the owner, open your account menu at the top right, then **People & access → People**, and choose **Make admin** beside their name.

| | Owner | Admin |
| --- | --- | --- |
| Invite people and revoke unused invites | Yes | Yes |
| Change or remove anyone's board roles | Yes | Yes, except the owner's |
| Approve or deny access requests | Yes | Yes |
| Allow agents and disconnect them | Yes | Yes, except the owner's |
| Add or remove admins | Yes | No |
| Open and edit every board | Yes | Only with a board role |
| Create, rename or delete boards, organize the Library, change the workspace theme | Yes | No |

**Make only people you trust with every board an admin.** An admin sees every board's name and can change their own board role. An admin's agents get that person's board roles and cannot manage access.

**Remove admin** takes effect on the person's next request, including in tabs they already have open. They keep their board roles and agent connections, and unused invites they created are revoked. To remove someone completely, remove each of their board roles. Removing the last one also ends their admin role, and an admin can do this to another admin.

### When the owner leaves

Admins can keep inviting and removing people, changing roles and managing agents. They cannot add admins, create boards or manage the Library. For that, someone with access to the server names a new owner:

1. Have the new owner sign in once with a role on any board. An admin can find their account ID in brackets beside their name under **People**. If it shows only `Member …`, get the ID from your sign-in provider. Verify that it is the right account.
2. Set `PMX_OWNER_ID` to that ID and restart. With Docker Compose, edit `canvas.env` and run `docker compose up -d`. Boards, people, admins and agent connections stay in place. Agents the new owner already connected now act with the owner's access to every board.
3. Sign in as the new owner and open a board. The former owner loses all access unless they also have separate board roles or were an admin before. Remove any you find under **People**. Under **Invites**, revoke unused links they may still hold.
4. If the former owner could read `canvas.env`, replace the sign-in client secret and `APP_SESSION_SECRET`, then restart. Everyone signs in again. If they own the GitHub OAuth App or Amp client, move it to an account the team controls.

Keep server access and the sign-in client with more than one person. An admin cannot do these steps from the browser.

## Configure sign-in

The one-process Bun and Docker hosts described here use writer tokens for remote MCP. Approve a connection only after matching the code and checking the board permissions. The [personal Amp Box](personal-box.md#choose-browser-sign-in) uses a separate Node issuer and OAuth consent. The offline workbench needs neither.

Copy one configuration: [GitHub](#github-preset), [Amp](#amp-preset), [custom OpenID Connect (OIDC)](#custom-oidc) or [both Amp and GitHub](#offer-both-amp-and-github). Replace the domain, client credentials and owner with your own. For a new installation, generate `APP_SESSION_SECRET` with `openssl rand -hex 32`. Store settings in the Bun service environment or a private Compose `canvas.env`. Keep secrets out of shell history, images and Git.

Remove unused provider settings rather than setting them to empty strings. [Canvas selects the provider](../hosted/oidc.ts#L62-L95) by the variable names it finds. For example, even `PMX_OIDC_USERINFO=false` selects custom OIDC.

### Offer both Amp and GitHub

Set `PMX_DUAL_LOGIN=true` to show **Sign in with Amp** and **Sign in with GitHub** on one screen. Leave `PMX_OIDC_*` unset. Register these exact callbacks on your own domain:

| Client | Callback |
| --- | --- |
| Sign in with Amp | `https://canvas.example.org/auth/callback` |
| [GitHub OAuth App](https://github.com/settings/applications/new) | `https://canvas.example.org/auth/callback/github` |

For Bun, put these settings in the service environment and restart it. For Docker Compose, put them in `canvas.env` and run `docker compose up --build -d`. Replace all examples. Generate a new installation's session secret with `openssl rand -hex 32`. When upgrading, keep your existing data directory or volume, owner ID, session secret and client credentials. If you started with GitHub, register the new GitHub callback on the same OAuth App.

```dotenv
PMX_CANVAS_PUBLIC_URL=https://canvas.example.org
PMX_DUAL_LOGIN=true
AMP_OAUTH_CLIENT_ID=your-amp-client-id
AMP_OAUTH_CLIENT_SECRET=your-amp-client-secret
PMX_GITHUB_CLIENT_ID=your-github-client-id
PMX_GITHUB_CLIENT_SECRET=your-github-client-secret
PMX_OWNER_ID=github:123456
APP_SESSION_SECRET=replace-with-generated-secret
```

Use **one owner**: the stable Amp subject or `github:<numeric ID>` (see below). Matching emails do not link accounts. Each account has its own grants and agent permissions. Existing MCP connections stay with their original account. Old invitations still require their original provider. A new invitation works once with either provider, so choose the account you want to use when accepting it.

To return to direct sign-in, remove the flag and the unused credentials, keep the owner's provider, and restore the single-provider callback. Reissue unused dual-login invitations. Custom OIDC remains a standalone option.

### GitHub preset

The [GitHub implementation](../hosted/oidc.ts#L111-L150) uses OAuth authorization code with S256 PKCE and reads `GET /user`. It requires an empty scope list. Do not add `repo`, `read:user` or `user:email`.

[Register the app and verify the owner](#2-register-github-and-set-the-owner). For an existing secret manager, use this template instead of generating `canvas.env`:

```dotenv
PMX_CANVAS_PUBLIC_URL=https://canvas.example.org
PMX_GITHUB_CLIENT_ID=your-client-id
PMX_GITHUB_CLIENT_SECRET=your-client-secret
PMX_OWNER_ID=github:123456
APP_SESSION_SECRET=replace-with-generated-secret
```

Start Bun or Docker as described below. Open your domain and sign in as the owner, then invite other people from Share. GitHub login requests [no OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) and needs no Amp account. Canvas reads the public profile and discards the GitHub token. Use a dedicated app because GitHub can return previously granted scopes for a reused app, which Canvas rejects.

Signing in alone grants no board access to guests. Use `github:<numeric ID>` for direct grants. Agents still need separate MCP authorization. Switching providers does not transfer access. Reissue invitations and agent credentials when switching.

### Amp preset

Register a confidential Sign in with Amp client with callback `https://canvas.example.org/auth/callback`. The [Amp preset](../hosted/oidc.ts#L155-L210) uses `https://auth.ampcode.com`, authorization code with S256 PKCE and `openid profile`. Use the owner's stable Amp `sub` for this client as-is, without an `amp:` prefix or email address.

```dotenv
PMX_CANVAS_PUBLIC_URL=https://canvas.example.org
AMP_OAUTH_CLIENT_ID=your-amp-client-id
AMP_OAUTH_CLIENT_SECRET=your-amp-client-secret
PMX_OWNER_ID=your-stable-amp-subject
APP_SESSION_SECRET=replace-with-generated-secret
```

### Custom OIDC

Configuration alone works for a single provider that supports [OIDC discovery](../hosted/oidc.ts#L155-L188) and [signed ID tokens](../hosted/oidc.ts#L245-L285). For example, to use the `work` realm:

1. Fetch `https://login.example/realms/work/.well-known/openid-configuration`. Copy the exact HTTPS `issuer` value, including any trailing slash. Check that discovery lists HTTPS authorization, token and JWKS endpoints.
2. Register a confidential web client with callback `https://canvas.example.org/auth/callback`, authorization code flow, S256 PKCE and `openid profile`. Use `client_secret_basic` if advertised or if the methods list is absent. Otherwise the provider must advertise `client_secret_post`. Request RS256 or ES256 ID tokens for this client.
3. Obtain the owner's `sub` for this client from the provider. For `sub=a72c`, the owner below combines the issuer and subject. Quote the value in a dotenv file so `#` does not start a comment. In a deployment settings field, enter the value without quotes. Do not substitute a username or email.

```dotenv
PMX_CANVAS_PUBLIC_URL=https://canvas.example.org
PMX_OIDC_ISSUER=https://login.example/realms/work
PMX_OIDC_CLIENT_ID=your-work-client-id
PMX_OIDC_CLIENT_SECRET=your-work-client-secret
PMX_OIDC_USERINFO=false
PMX_OWNER_ID="oidc:https://login.example/realms/work#a72c"
APP_SESSION_SECRET=replace-with-generated-secret
```

Set `PMX_OIDC_USERINFO=true` only if you need additional profile claims. Canvas then requires a bearer token and a UserInfo endpoint that returns the same `sub` as the ID token. Switching issuers does not transfer grants.

A different OAuth-only service without ID tokens, a provider requiring another client authentication method, or a second provider alongside custom OIDC needs code. Start with [provider selection and identity validation](../hosted/oidc.ts) and [callback routing](../hosted/auth.ts#L132-L205). Give new identities their own namespace and extend the [login tests](../tests/unit/hosted-oidc.test.ts). Never link accounts by email.

### Check sign-in separately from MCP

1. After restarting, open `/auth/signin` in a private window. A single provider redirects immediately. With both enabled, test each button in a separate browser profile. Complete sign-in, check the registered callback and open a known board as the owner. `/health` alone cannot verify this. Test a fresh invitation with another account and confirm the link cannot be reused.
2. Start a new connection from an MCP client. Browser sign-in alone must not authorize it. On Bun or Compose, match the device code and check board permissions before approving a writer token. On a [personal Box](personal-box.md#choose-browser-sign-in), decline the OAuth request first and confirm the client gets no access. Start again, review the requesting client and account, then approve and check that the agent sees only permitted boards.

## Plain Bun host

Use the [source build](#1-build-from-a-clean-checkout) and supply the selected provider settings in the service environment. For example, with an operator-owned `/srv/pmx/live`:

```sh
bun src/cli/index.ts serve --data-dir /srv/pmx/live --host 127.0.0.1 --port 4313 --public-url https://canvas.example.org
```

The corresponding variables are `PMX_CANVAS_DATA_DIR`, `PMX_CANVAS_HOST`, `PMX_CANVAS_PORT` and `PMX_CANVAS_PUBLIC_URL`. Flags win. The hosted default bind is `127.0.0.1:4313`. Set the data directory and public URL explicitly. Run as an unprivileged service account with a private writable data directory on a local filesystem. Use a supervisor to run the foreground command. SIGINT and SIGTERM flush pending changes and close SQLite before exit.

Terminate TLS at a reverse proxy, forward the whole origin (including `/auth/`, `/mcp` and event streams), preserve the browser's Origin header, disable response buffering for streams, and allow uploads up to 20 MiB. Do not mount at a URL subpath. Keep the upstream HTTP port private. For example, a Caddy site can use `reverse_proxy 127.0.0.1:4313`. `GET /health` should return `{"ok":true,"configured":true}`. Open the public URL and sign in to check the actual provider and callback.

Monitor `/health` for `warning: "low-disk-space"` even on HTTP 200. It appears at 1 GiB or less available on the database volume. The service also logs warning transitions. A full or inaccessible volume or failed SQLite journal write returns 503. After fixing storage, retry a rolled-back journal edit with its original request ID. A fresh journal commit clears the failure. If the standalone server says the change is in memory only, keep it running and restore database access without repeating the action.

## Docker Compose

From the checkout, create `canvas.env` with `PMX_CANVAS_PUBLIC_URL` and the selected sign-in settings above, one `NAME=value` per line. Restrict the file to the service operator. Run `docker compose up --build -d`, then `docker compose ps`. The non-root process uses `/data/live` in the `canvas-data` volume. The example publishes only on host loopback for the reverse proxy. Keep the volume across container replacements; `docker compose down -v` deletes it.

Before enabling the proxy, [check the signed-out routes](#3-start-privately-and-verify-sign-in). For GitHub you can run the same check with `docker compose exec -T canvas bun -e` instead of `bun --env-file=canvas.env -e`. For other providers expect their authorization URL, or a chooser at `/auth/signin` for dual login. Then [check browser sign-in and MCP separately](#check-sign-in-separately-from-mcp).

## Upgrade and roll back

No published release supports hosting yet. **Do not host npm `pmx-canvas@0.14.1`:** it ignores hosted settings and starts without sign-in. Upgrade your source checkout to a commit on `main` that you have reviewed.

**Take a full snapshot first.** The [built-in backup](#back-up-and-recover-content) leaves out access grants, invitations, writer tokens and secrets. After restoring only that, guests can't sign in and agents get 401. The snapshot below keeps the whole data directory and `canvas.env`. It contains secrets, so also store a copy in encrypted storage off the machine.

Ask people to stop editing until your checks pass. A rollback discards everything saved after the snapshot. Run each path in one shell from the checkout, and stop if a command fails.

### Choose a revision

```sh
git fetch origin
git log --oneline HEAD..origin/main
git diff HEAD origin/main -- CHANGELOG.md docs/self-hosting.md docker-compose.yml
revision=$(git rev-parse origin/main)
```

Set `revision` to an earlier commit if you reviewed one. Check that its [Test workflow](https://github.com/pskoett/pmx-canvas/actions/workflows/test.yml) passed. Keep the public URL, owner ID, client credentials and `APP_SESSION_SECRET` unchanged. Canvas updates its databases when it starts; there is no migration command.

### Upgrade Docker Compose

These commands expect the default `/data/live` directory. If you set `PMX_CANVAS_DATA_DIR`, replace `live` with that directory's name here and in the rollback.

```sh
snapshot="$HOME/pmx-snapshots/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$HOME/pmx-snapshots" && mkdir -m 700 "$snapshot"
git rev-parse HEAD > "$snapshot/revision" && cp canvas.env "$snapshot/"
docker compose stop
docker compose run --rm -T --entrypoint tar canvas -C /data -cf - live > "$snapshot/data.tar"
tar -tf "$snapshot/data.tar"
```

The list must include `live/.pmx-canvas/canvas.db`, `live/grants.sqlite` and `live/writers.sqlite`. Then build and start the new revision. The `canvas-data` volume stays in place.

```sh
git checkout --detach "$revision"
docker compose up --build -d --wait
```

### Upgrade plain Bun

This example uses the data directory from [the setup](#3-start-privately-and-verify-sign-in) and a systemd service named `pmx-canvas`. Substitute your own path and supervisor commands.

```sh
snapshot="$HOME/pmx-snapshots/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$HOME/pmx-snapshots" && mkdir -m 700 "$snapshot"
git rev-parse HEAD > "$snapshot/revision" && cp canvas.env "$snapshot/"
sudo systemctl stop pmx-canvas
tar -C "$HOME/pmx-data" -cf "$snapshot/data.tar" live
tar -tf "$snapshot/data.tar"
```

Check for the same three database files. The build rewrites tracked files, so a plain `git pull` or checkout refuses to continue. `--force` discards those files **and any other edits to tracked files**. It keeps `canvas.env`.

```sh
git checkout --force --detach "$revision"
bun install --frozen-lockfile && bun run build
sudo systemctl start pmx-canvas
```

### Check the upgrade

1. `curl -fsS http://127.0.0.1:4313/health` must return `"ok":true` and `"configured":true`. Repeat the [signed-out checks](#3-start-privately-and-verify-sign-in).
2. Sign in as the owner on the public URL. Open a known board and download an uploaded file. Check the people, admins and invitations under **People & access** in the account menu.
3. Ask a guest to sign in and open their board. Check that an existing agent connection still lists its boards.

### Roll back

Restore the old build together with its snapshot. Don't start the old build on upgraded data. If you opened a new shell, set `snapshot` to the directory you created before the upgrade. The commands keep the upgraded data in a `live-failed-…` directory.

Docker Compose:

```sh
docker compose stop
git checkout --detach "$(cat "$snapshot/revision")"
cp "$snapshot/canvas.env" canvas.env
docker compose build
docker compose run --rm -T --entrypoint sh canvas -c 'mv /data/live "/data/live-failed-$(date -u +%Y%m%dT%H%M%SZ)" && tar -C /data -xf -' < "$snapshot/data.tar"
docker compose up -d --wait
```

Plain Bun:

```sh
sudo systemctl stop pmx-canvas
mv "$HOME/pmx-data/live" "$HOME/pmx-data/live-failed-$(date -u +%Y%m%dT%H%M%SZ)" && tar -C "$HOME/pmx-data" -xf "$snapshot/data.tar"
cp "$snapshot/canvas.env" canvas.env
git checkout --force --detach "$(cat "$snapshot/revision")"
bun install --frozen-lockfile && bun run build
sudo systemctl start pmx-canvas
```

Repeat the checks above. **Access also returns to its state at the snapshot.** Revoke again any person, admin or agent you removed since then, and add again any admin you made. An invitation claimed after the snapshot can be claimed again.

## Back up and recover content

```sh
bun src/cli/index.ts backup --data-dir "$HOME/pmx-data/live" --to "$HOME/pmx-data/backups"
bun src/cli/index.ts restore "$HOME/pmx-data/backups/canvas-XXXXXX" --data-dir "$HOME/pmx-data/recovered"
```

Use the bundle directory printed by `backup`. `VACUUM INTO` snapshots committed boards, cards and original upload bytes together, including committed WAL changes. Pause writes and gracefully stop the service first if pending edits must be included. The bundle contains only `canvas.db` and a SHA-256 manifest. The copy drops the old backup schedule and agent steering queue and cancels pending import requests. Request an import again to let a new agent read the original. Transfer both files to trusted, encrypted off-machine storage. The checksum detects corruption, not malicious replacement of both files. For upgrades, take a [full snapshot](#upgrade-and-roll-back) instead. Hosted backups are not automatically pruned.

Restore with the matching software version to a **new, not yet existing** data directory. Restore checks the database checksum, SQLite integrity and original attachment hashes, and rejects live backup settings, queued steering or pending consent. Start `serve` with the recovered directory and a fresh session secret. Sign in, open a known card and compare a downloaded original to its saved hash. Writer tokens, grants, invitations and deployment secrets are not in the bundle. Old writer tokens must return 401 at `/mcp`. Re-grant access and issue replacement credentials deliberately. Do not copy old SQLite sidecars or operator databases into the recovery directory.

With Compose, `docker compose exec canvas pmx-canvas backup --to /data/backups` uses `/data/live`. Copy the resulting bundle off the volume with `docker compose cp canvas:/data/backups/<bundle> ./`. To recover a bundle already under `/data/backups`, stop the service and run `docker compose run --rm canvas restore /data/backups/<bundle> --data-dir /data/recovered`. Set `PMX_CANVAS_DATA_DIR=/data/recovered` and rotate `APP_SESSION_SECRET` in `canvas.env` before `docker compose up -d`. Keep the original volume until the recovery drill passes.
