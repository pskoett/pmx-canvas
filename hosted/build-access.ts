import { readFileSync } from 'node:fs';

/** Embed the hosted-only browser bundle in the Box server, never in the offline package. */
export function bundleAccess(entry = 'access-ui.tsx') {
  const result = Bun.spawnSync([process.execPath, 'build', import.meta.dir + '/' + entry, '--minify', '--format=iife']);
  if (!result.success) throw Error(result.stderr.toString());
  return result.stdout.toString();
}

export function connectorIcon() {
  return readFileSync(import.meta.dir + '/connector-icon.png', 'base64');
}
