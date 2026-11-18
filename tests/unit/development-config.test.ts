import { expect, test } from 'bun:test';

test('development scripts use an available project command', async () => {
  const pkg = (await Bun.file(new URL('../../package.json', import.meta.url)).json()) as {
    scripts: Record<string, string>;
  };
  for (const [name, script] of Object.entries(pkg.scripts)) {
    if (name !== 'dev' && !name.startsWith('dev:')) continue;
    const command = script.split(/\s+/)[0]!;
    expect(Bun.which(command), `${name} requires missing command ${command}`).not.toBeNull();
  }
});
