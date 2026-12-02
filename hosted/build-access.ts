/** Embed the hosted-only browser bundle in the Box server, never in the offline package. */
export function bundleAccess() {
  const result = Bun.spawnSync([
    process.execPath,
    'build',
    import.meta.dir + '/access-ui.tsx',
    '--minify',
    '--format=iife',
  ]);
  if (!result.success) throw Error(result.stderr.toString());
  return result.stdout.toString();
}
