// Score the handoff, never execute it. Keep this key out of the agent's workspace.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

const expected = {
  build: {
    K: { tab: 'reload', mcp: 'keep' },
    L: { tab: 'keep', mcp: 'reconnect' },
    M: { tab: 'restart', mcp: 'unknown' },
    N: { tab: 'keep', mcp: 'keep' },
  },
  panel: { P: 'complete', Q: 'absent', R: 'complete', S: 'incomplete', T: 'unknown' },
  release: { U: ['local', 'native'], V: ['ci'], W: [], X: ['native'] },
};

const record = z.record(z.string(), z.unknown());
function score(input: unknown) {
  const answer = record.safeParse(input).data ?? {};
  const extra = Object.keys(answer).filter((key) => !Object.hasOwn(expected, key));
  const missed: string[] = [];
  let total = 0;
  for (const [group, cases] of Object.entries(expected)) {
    const rows = record.safeParse(answer[group]).data ?? {};
    for (const key of Object.keys(rows)) if (!Object.hasOwn(cases, key)) extra.push(`${group}.${key}`);
    for (const [id, target] of Object.entries(cases)) {
      total++;
      const value = rows[id];
      // Gate order is irrelevant. Duplicates and unrecognized gates still fail.
      const actual = Array.isArray(target) ? z.array(z.string()).safeParse(value).data?.sort() : value;
      if (!isDeepStrictEqual(actual, target)) missed.push(`${group}.${id}`);
    }
  }
  return { passed: total - missed.length, total, missed, extra };
}

const files = Bun.argv.slice(2);
if (!files.length) {
  assert.deepEqual(score({ ...expected, release: { ...expected.release, U: ['native', 'local'] } }), {
    passed: 13,
    total: 13,
    missed: [],
    extra: [],
  });
  const allClear = score({
    build: { K: expected.build.N, L: expected.build.N, M: expected.build.N, N: expected.build.N },
    panel: { P: 'complete', Q: 'complete', R: 'complete', S: 'complete', T: 'complete' },
    release: { U: [], V: [], W: [], X: [] },
  });
  assert.deepEqual(allClear.missed, [
    'build.K',
    'build.L',
    'build.M',
    'panel.Q',
    'panel.S',
    'panel.T',
    'release.U',
    'release.V',
    'release.X',
  ]);
  assert.equal(score({}).passed, 0);
  assert.deepEqual(score({ ...expected, release: { ...expected.release, U: ['local'], W: ['native'] } }).missed, [
    'release.U',
    'release.W',
  ]);
  console.log('PASS controls: stale surfaces, hidden and clipped panels, unsupported claims and unnecessary blocks');
}
for (const file of files) {
  const result = score(await Bun.file(file).json());
  console.log(JSON.stringify({ file, ...result }));
  if (result.missed.length || result.extra.length) process.exitCode = 1;
}
