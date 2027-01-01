# Host PMX Canvas

Start with **Docker Compose and GitHub sign-in**. Compose handles the build, storage and restarts. [Use Bun instead](#plain-bun-host) to manage them yourself. To share a local board without hosting Canvas, [use Pi Roam](pi-roam.md).

## Docker Compose

You'll need a GitHub account, a domain you control and a server with Docker Compose, Git, OpenSSL and Caddy for HTTPS. Keep this site offline until step 3 passes.

### 1. Get the source

Use the source for [PMX Canvas 0.15.1](https://github.com/pskoett/pmx-canvas/releases/tag/v0.15.1). The npm package includes the hosted server, but the Compose file and the scripts to check sign-in and upgrade the server are in the repository.

```sh
git clone https://github.com/pskoett/pmx-canvas.git
cd pmx-canvas
git switch --detach v0.15.1
```

**Need saved board or card images?** Version 0.15.1 predates this feature. Use a reviewed checkout that includes `docker/chromium-seccomp.json` instead of switching to that tag. Keep the profile and `docker-compose.yml` together and check the [sandbox requirements](hosting-reference.md#docker-compose) before starting.

### 2. Register GitHub and set the owner

[Create a GitHub OAuth App](https://github.com/settings/applications/new) just for Canvas. Leave device flow off. Replace `canvas.example.org` with your domain in both URLs:

- Homepage URL: `https://canvas.example.org`
- Authorization callback URL: `https://canvas.example.org/auth/callback`

Copy the client ID and generate a client secret. Find the owner's numeric `id` at `https://api.github.com/users/USERNAME` or run `gh api user --jq .id` as the owner. Check the account carefully. The owner can open every board.

Run this once in `pmx-canvas` to create a private `canvas.env`. It won't overwrite an existing file.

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

Edit `canvas.env` privately. Replace the domain, client ID, client secret and `123456`. Keep the `github:` prefix and the generated session secret. Never commit this file.

### 3. Start privately and verify sign-in

Run these commands in `pmx-canvas`. The sign-in check runs inside the container, so you don't need to install Bun.

```sh
docker compose up --build -d --wait
docker compose ps
docker compose exec -T canvas bun - \
  < scripts/check-github-sign-in.ts
```

Look for `127.0.0.1:4313` and **Canvas redirects to GitHub and rejects signed-out board requests.** If either is missing, stop and [check the server](hosting-reference.md#check-the-private-server). A healthy container alone doesn't prove your boards are private.

Docker stores your boards in `canvas-data`. Keep that volume. `docker compose down -v` deletes it.

### 4. Enable HTTPS and invite one teammate

Point your domain at the server. Open ports 80 and 443 for Caddy and keep 4313 private. Add this site to the Caddyfile on the same server and reload Caddy:

```caddyfile
canvas.example.org {
	reverse_proxy 127.0.0.1:4313 {
		flush_interval -1
	}
}
```

1. Open your HTTPS address in a private window and sign in with GitHub as the owner. On Home, choose **New board**, name it and choose **Create**. If you can't create a board, check the account and numeric ID.
2. Open the board and choose **Share → Can view → Copy invite link**. Leave **Allow agents** off. Sharing from Home would include every board, even future ones.
3. Send the link privately. Ask your teammate to sign in, bookmark the board and check that they can view it but can't edit it. The first other account to claim the link gets access. The link expires after seven days by default. Access lasts until you remove it.

Your board is ready. For a team, [add a second admin](hosting-reference.md#add-admins-and-replace-the-owner).

## Plain Bun host

You'll need [Bun](https://bun.sh/docs/installation) 1.4.4 or newer, Git, OpenSSL, Caddy, a domain and a GitHub account.

As a non-root user, [follow steps 1 and 2](#1-get-the-source). Use your browser's **Back** button before step 3. Keep the site offline until the check passes.

```sh
bun install --frozen-lockfile &&
bun run build &&
bun --env-file=canvas.env src/cli/index.ts serve \
  --data-dir "$HOME/pmx-data/live" \
  --host 127.0.0.1 --port 4313
```

When you see `login: GitHub`, open a second terminal in `pmx-canvas`:

```sh
bun --env-file=canvas.env scripts/check-github-sign-in.ts
```

Continue only if you see **Canvas redirects to GitHub and rejects signed-out board requests.** Otherwise [check the server](hosting-reference.md#check-the-private-server).

[Enable HTTPS and invite one teammate](#4-enable-https-and-invite-one-teammate). [Set up automatic restarts](hosting-reference.md#plain-bun-host).

## After setup

### Configure sign-in

You can [change providers](hosting-reference.md#configure-sign-in) to offer Amp, GitHub, both or a custom OpenID Connect provider. Browser sign-in doesn't connect an assistant. These servers use [writer tokens](hosting-reference.md#check-sign-in-separately-from-mcp). For the OAuth connection in ChatGPT or Claude, use a [personal Amp Box](personal-box.md#connect-from-a-shared-board-link).

### Upgrade and roll back

Only the operator updates the server. [Take a full snapshot before you upgrade](hosting-reference.md#upgrade-and-roll-back). A [content backup](hosting-reference.md#back-up-and-recover-content) leaves out access, invitations and credentials. If an update fails, [restore the previous build and its matching data](hosting-reference.md#roll-back).
