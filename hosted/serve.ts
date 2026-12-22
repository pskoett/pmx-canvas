import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ownerConfig } from './oidc.js';
import { startHosted } from './server.js';

export function serve(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      'data-dir': { type: 'string' },
      host: { type: 'string' },
      port: { type: 'string' },
      'public-url': { type: 'string' },
    },
  });
  const data = values['data-dir'] ?? process.env.PMX_CANVAS_DATA_DIR;
  const host = values.host ?? process.env.PMX_CANVAS_HOST ?? '127.0.0.1';
  const port = values.port ?? process.env.PMX_CANVAS_PORT ?? '4313';
  const url = URL.parse(values['public-url'] ?? process.env.PMX_CANVAS_PUBLIC_URL ?? '');
  if (!data?.trim()) throw Error('Set --data-dir or PMX_CANVAS_DATA_DIR to a private workspace directory.');
  if (!host.trim()) throw Error('--host must name a listening address.');
  if (!/^\d+$/.test(port) || +port < 1 || +port > 65535) throw Error('--port must be 1 through 65535.');
  if (!url || url.protocol !== 'https:' || url.href !== `${url.origin}/`)
    throw Error('Set --public-url or PMX_CANVAS_PUBLIC_URL to the public HTTPS origin, without credentials or path.');
  const config = ownerConfig(url.origin, process.env);
  if (!config) {
    if (process.env.PMX_DUAL_LOGIN && process.env.PMX_DUAL_LOGIN !== 'false')
      throw Error(
        'For PMX_DUAL_LOGIN=true, set both Amp and GitHub client IDs and secrets, PMX_OWNER_ID (Amp subject or github:<numeric ID>) and APP_SESSION_SECRET (at least 32 characters). Remove PMX_OIDC_* settings.',
      );
    if (Object.keys(process.env).some((key) => key.startsWith('PMX_GITHUB_')))
      throw Error(
        'Invalid GitHub configuration. Set PMX_GITHUB_CLIENT_ID, PMX_GITHUB_CLIENT_SECRET, PMX_OWNER_ID (github:<numeric ID>) and APP_SESSION_SECRET (at least 32 characters). Remove Amp and OIDC credentials.',
      );
    const oidc = Object.keys(process.env).some((key) => key.startsWith('PMX_OIDC_'));
    throw Error(
      `Invalid ${oidc ? 'OIDC' : 'Sign in with Amp'} configuration. Check ${oidc ? 'PMX_OIDC_ISSUER (HTTPS), PMX_OIDC_CLIENT_ID, PMX_OIDC_CLIENT_SECRET, PMX_OIDC_USERINFO (true/false), PMX_OWNER_ID (oidc:<issuer>#<sub>)' : 'AMP_OAUTH_CLIENT_ID, AMP_OAUTH_CLIENT_SECRET, PMX_OWNER_ID (Amp subject)'} and APP_SESSION_SECRET (at least 32 characters).`,
    );
  }
  const directory = resolve(data);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  startHosted(directory, +port, config, host);
  console.log(
    `Serving ${url.origin} on ${host}:${port}; data: ${directory}; login: ${config.additionalGitHub ? 'Amp and GitHub' : config.github ? 'GitHub' : config.oidc ? 'OIDC' : 'Amp'}`,
  );
}
