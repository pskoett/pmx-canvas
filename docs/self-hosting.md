# Optional: self-host PMX Canvas for sharing

**Start locally with `pmx-canvas`.** The default workbench runs offline without a login, domain or server setup. `pmx-canvas serve` without hosted settings also runs locally. Keep that listener private.

Follow this guide only if you want to share boards on your own domain. Run one Bun process and one SQLite workspace per data directory. Hosted mode requires sign-in and disables local-only operations.

## Configure sign-in

The one-process Bun and Docker hosts described here use writer tokens for remote MCP. Approve a connection only after matching the code and checking the board permissions. The [personal Amp Box](personal-box.md#choose-browser-sign-in) uses a separate Node issuer and OAuth consent. The offline workbench needs neither.

Choose GitHub, Amp or custom OpenID Connect (OIDC) for direct sign-in, or [offer both Amp and GitHub](#offer-both-amp-and-github). Use a public HTTPS origin, for example `https://canvas.example.org`. For a single provider, register `<origin>/auth/callback` as the exact redirect URI. Keep secrets out of shell history, Docker images and source control.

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

1. [Register a dedicated GitHub OAuth App](https://github.com/settings/applications/new) for your installation. Set Homepage URL to `https://canvas.example.org` and Authorization callback URL to `https://canvas.example.org/auth/callback`, replacing the domain in both. Leave device flow off. Copy the client ID and generate a client secret.
2. Find the owner's numeric account ID with `gh api user --jq .id` while signed in as that person, or check the `id` field at `https://api.github.com/users/USERNAME`. Verify the account before granting ownership. Use `github:123456` for ID `123456`, never a handle or email.
3. Generate a session secret with `openssl rand -hex 32`. Replace all example values below. Set them in the Bun service's private environment or in `canvas.env` for Docker Compose. Leave `AMP_OAUTH_*` and `PMX_OIDC_*` unset.

```dotenv
PMX_CANVAS_PUBLIC_URL=https://canvas.example.org
PMX_GITHUB_CLIENT_ID=your-client-id
PMX_GITHUB_CLIENT_SECRET=your-client-secret
PMX_OWNER_ID=github:123456
APP_SESSION_SECRET=replace-with-generated-secret
```

Start Bun or Docker as described below. Open your domain and sign in as the owner, then invite other people from Share. GitHub login requests [no OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) and needs no Amp account. Canvas reads the public profile and discards the GitHub token. Use a dedicated app because GitHub can return previously granted scopes for a reused app, which Canvas rejects.

Signing in alone grants no board access to guests. Use `github:<numeric ID>` for direct grants. Agents still need separate MCP authorization. Switching providers does not transfer access. Reissue invitations and agent credentials when switching.

### Amp preset or custom OIDC

Register a confidential web client with `<origin>/auth/callback`. Set `PMX_CANVAS_PUBLIC_URL` to your HTTPS origin and use one column below. Leave `PMX_GITHUB_*` and `PMX_DUAL_LOGIN` unset. For custom OIDC, omit the Amp credentials too.

| Setting | Standard OpenID Connect | Sign in with Amp |
| --- | --- | --- |
| Issuer | `PMX_OIDC_ISSUER`: exact HTTPS issuer, including realm path, not the discovery URL | Built in. Leave **all** `PMX_OIDC_*` settings unset. |
| Client | `PMX_OIDC_CLIENT_ID`, `PMX_OIDC_CLIENT_SECRET` | `AMP_OAUTH_CLIENT_ID`, `AMP_OAUTH_CLIENT_SECRET` |
| Owner | `PMX_OWNER_ID=oidc:<exact issuer>#<subject for this client>` | `PMX_OWNER_ID=<stable Amp subject>` |
| Browser sessions | `APP_SESSION_SECRET`: at least 32 random characters | Same |

Use the provider's authorization code flow with S256 PKCE, `openid profile` scopes and RS256 or ES256 ID tokens. The server prefers `client_secret_basic` and also supports advertised `client_secret_post`. Set `PMX_OIDC_USERINFO=true` to read profile claims from UserInfo after checking that its subject matches the signed token. Emails are not subject IDs. Changing issuers does not transfer grants.

## Plain Bun host

Install Bun 1.4.4 or newer and a package build containing hosted support (`bun install --global pmx-canvas` after release). From a checkout, use `bun install --frozen-lockfile && bun run build` and substitute `bun src/cli/index.ts` for `pmx-canvas`.

```sh
pmx-canvas serve --data-dir /srv/pmx/live --host 127.0.0.1 --port 4313 --public-url https://canvas.example.org
```

The corresponding variables are `PMX_CANVAS_DATA_DIR`, `PMX_CANVAS_HOST`, `PMX_CANVAS_PORT` and `PMX_CANVAS_PUBLIC_URL`. Flags win. The hosted default bind is `127.0.0.1:4313`. Set the data directory and public URL explicitly. Run as an unprivileged service account with a private writable data directory on a local filesystem. Use a supervisor to run the foreground command. SIGINT and SIGTERM flush pending changes and close SQLite before exit.

Terminate TLS at a reverse proxy, forward the whole origin (including `/auth/`, `/mcp` and event streams), preserve the browser's Origin header, disable response buffering for streams, and allow uploads up to 20 MiB. Do not mount at a URL subpath. Keep the upstream HTTP port private. For example, a Caddy site can use `reverse_proxy 127.0.0.1:4313`. `GET /health` should return `{"ok":true,"configured":true}`. Open the public URL and sign in to check the actual provider and callback.

Monitor `/health` for `warning: "low-disk-space"` even on HTTP 200. It appears at 1 GiB or less available on the database volume. The service also logs warning transitions. A full or inaccessible volume or failed SQLite journal write returns 503. After fixing storage, retry a rolled-back journal edit with its original request ID. A fresh journal commit clears the failure. If the standalone server says the change is in memory only, keep it running and restore database access without repeating the action.

## Docker Compose

From the checkout, create `canvas.env` with `PMX_CANVAS_PUBLIC_URL` and the selected sign-in settings above, one `NAME=value` per line. Restrict the file to the service operator. Run `docker compose up --build -d`, then `docker compose ps`. The non-root process uses `/data/live` in the `canvas-data` volume. The example publishes only on host loopback for the reverse proxy. Keep the volume across container replacements; `docker compose down -v` deletes it.

For either host, open `/auth/signin` in a private window. A single provider redirects immediately. With both configured, check that each button opens its own provider and returns to the callback registered above. Verify the owner can still open a known board. Test a new invitation with a separate account and confirm the link cannot be reused.

## Back up and recover content

```sh
pmx-canvas backup --data-dir /srv/pmx/live --to /srv/backups
pmx-canvas restore /srv/backups/canvas-XXXXXX --data-dir /srv/pmx/recovered
```

Use the bundle directory printed by `backup`. `VACUUM INTO` snapshots committed boards, cards and original upload bytes together, including committed WAL changes. Pause writes and gracefully stop the service first if pending edits must be included. The bundle contains only `canvas.db` and a SHA-256 manifest. The copy drops the old backup schedule and agent steering queue and cancels pending import requests. Request an import again to let a new agent read the original. Transfer both files to trusted, encrypted off-machine storage. The checksum detects corruption, not malicious replacement of both files. Keep a backup before every upgrade. Hosted backups are not automatically pruned.

Restore with the matching software version to a **new, not yet existing** data directory. Restore checks the database checksum, SQLite integrity and original attachment hashes, and rejects live backup settings, queued steering or pending consent. Start `serve` with the recovered directory and a fresh session secret. Sign in, open a known card and compare a downloaded original to its saved hash. Writer tokens, grants, invitations and deployment secrets are not in the bundle. Old writer tokens must return 401 at `/mcp`. Re-grant access and issue replacement credentials deliberately. Do not copy old SQLite sidecars or operator databases into the recovery directory.

With Compose, `docker compose exec canvas pmx-canvas backup --to /data/backups` uses `/data/live`. Copy the resulting bundle off the volume with `docker compose cp canvas:/data/backups/<bundle> ./`. To recover a bundle already under `/data/backups`, stop the service and run `docker compose run --rm canvas restore /data/backups/<bundle> --data-dir /data/recovered`. Set `PMX_CANVAS_DATA_DIR=/data/recovered` and rotate `APP_SESSION_SECRET` in `canvas.env` before `docker compose up -d`. Keep the original volume until the recovery drill passes.
