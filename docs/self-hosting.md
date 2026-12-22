# Optional: self-host PMX Canvas for sharing

**Start locally with `pmx-canvas`.** The default workbench runs offline without a login, domain or server setup. `pmx-canvas serve` without hosted settings also runs locally. Keep that listener private.

Follow this guide only if you want to share boards on your own domain. Run one Bun process and one SQLite workspace per data directory. Hosted mode requires sign-in and disables local-only operations.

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

### Amp preset

Register a confidential Sign in with Amp client with callback `https://canvas.example.org/auth/callback`. The [Amp preset](../hosted/oidc.ts#L151-L206) uses `https://auth.ampcode.com`, authorization code with S256 PKCE and `openid profile`. Use the owner's stable Amp `sub` for this client as-is, without an `amp:` prefix or email address.

```dotenv
PMX_CANVAS_PUBLIC_URL=https://canvas.example.org
AMP_OAUTH_CLIENT_ID=your-amp-client-id
AMP_OAUTH_CLIENT_SECRET=your-amp-client-secret
PMX_OWNER_ID=your-stable-amp-subject
APP_SESSION_SECRET=replace-with-generated-secret
```

### Custom OIDC

Configuration alone works for a single provider that supports [OIDC discovery](../hosted/oidc.ts#L151-L184) and [signed ID tokens](../hosted/oidc.ts#L241-L278). For example, to use the `work` realm:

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

Install Bun 1.4.4 or newer and a package build containing hosted support (`bun install --global pmx-canvas` after release). From a checkout, use `bun install --frozen-lockfile && bun run build` and substitute `bun src/cli/index.ts` for `pmx-canvas`.

```sh
pmx-canvas serve --data-dir /srv/pmx/live --host 127.0.0.1 --port 4313 --public-url https://canvas.example.org
```

The corresponding variables are `PMX_CANVAS_DATA_DIR`, `PMX_CANVAS_HOST`, `PMX_CANVAS_PORT` and `PMX_CANVAS_PUBLIC_URL`. Flags win. The hosted default bind is `127.0.0.1:4313`. Set the data directory and public URL explicitly. Run as an unprivileged service account with a private writable data directory on a local filesystem. Use a supervisor to run the foreground command. SIGINT and SIGTERM flush pending changes and close SQLite before exit.

Terminate TLS at a reverse proxy, forward the whole origin (including `/auth/`, `/mcp` and event streams), preserve the browser's Origin header, disable response buffering for streams, and allow uploads up to 20 MiB. Do not mount at a URL subpath. Keep the upstream HTTP port private. For example, a Caddy site can use `reverse_proxy 127.0.0.1:4313`. `GET /health` should return `{"ok":true,"configured":true}`. Open the public URL and sign in to check the actual provider and callback.

Monitor `/health` for `warning: "low-disk-space"` even on HTTP 200. It appears at 1 GiB or less available on the database volume. The service also logs warning transitions. A full or inaccessible volume or failed SQLite journal write returns 503. After fixing storage, retry a rolled-back journal edit with its original request ID. A fresh journal commit clears the failure. If the standalone server says the change is in memory only, keep it running and restore database access without repeating the action.

## Docker Compose

From the checkout, create `canvas.env` with `PMX_CANVAS_PUBLIC_URL` and the selected sign-in settings above, one `NAME=value` per line. Restrict the file to the service operator. Run `docker compose up --build -d`, then `docker compose ps`. The non-root process uses `/data/live` in the `canvas-data` volume. The example publishes only on host loopback for the reverse proxy. Keep the volume across container replacements; `docker compose down -v` deletes it.

After startup, [check browser sign-in and MCP separately](#check-sign-in-separately-from-mcp).

## Back up and recover content

```sh
pmx-canvas backup --data-dir /srv/pmx/live --to /srv/backups
pmx-canvas restore /srv/backups/canvas-XXXXXX --data-dir /srv/pmx/recovered
```

Use the bundle directory printed by `backup`. `VACUUM INTO` snapshots committed boards, cards and original upload bytes together, including committed WAL changes. Pause writes and gracefully stop the service first if pending edits must be included. The bundle contains only `canvas.db` and a SHA-256 manifest. The copy drops the old backup schedule and agent steering queue and cancels pending import requests. Request an import again to let a new agent read the original. Transfer both files to trusted, encrypted off-machine storage. The checksum detects corruption, not malicious replacement of both files. Keep a backup before every upgrade. Hosted backups are not automatically pruned.

Restore with the matching software version to a **new, not yet existing** data directory. Restore checks the database checksum, SQLite integrity and original attachment hashes, and rejects live backup settings, queued steering or pending consent. Start `serve` with the recovered directory and a fresh session secret. Sign in, open a known card and compare a downloaded original to its saved hash. Writer tokens, grants, invitations and deployment secrets are not in the bundle. Old writer tokens must return 401 at `/mcp`. Re-grant access and issue replacement credentials deliberately. Do not copy old SQLite sidecars or operator databases into the recovery directory.

With Compose, `docker compose exec canvas pmx-canvas backup --to /data/backups` uses `/data/live`. Copy the resulting bundle off the volume with `docker compose cp canvas:/data/backups/<bundle> ./`. To recover a bundle already under `/data/backups`, stop the service and run `docker compose run --rm canvas restore /data/backups/<bundle> --data-dir /data/recovered`. Set `PMX_CANVAS_DATA_DIR=/data/recovered` and rotate `APP_SESSION_SECRET` in `canvas.env` before `docker compose up -d`. Keep the original volume until the recovery drill passes.
