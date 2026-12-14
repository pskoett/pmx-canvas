import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { GUIDE } from '../acceptance/guide.ts';

test('acceptance rejects runner and global errors even when individual tests passed', () => {
  const root = mkdtempSync(join(tmpdir(), 'pmx-acceptance-runner-'));
  try {
    mkdirSync(join(root, 'scripts'));
    mkdirSync(join(root, 'tests/acceptance'), { recursive: true });
    mkdirSync(join(root, 'tests/e2e'));
    const helpers = ['tests/e2e/with-box.ts', 'tests/e2e/box-navigation-fixture.ts'];
    for (const helper of helpers) writeFileSync(join(root, helper), 'original');
    cpSync(resolve(import.meta.dir, '../../scripts/acceptance.ts'), join(root, 'scripts/acceptance.ts'));
    writeFileSync(
      join(root, 'tests/acceptance/guide.ts'),
      `export const CORE_TOUCHES = [];
export const GUIDE = [{ id: '01', title: 'Fixture', touches: ${JSON.stringify(GUIDE.find((row) => row.id === '33')!.touches)}, pass: ['Fixture passed'], e2e: ['fixture'], ownerChecks: ['Native fixture check'] }];`,
    );
    writeFileSync(
      join(root, 'scripts/run-playwright.sh'),
      'printf "%s" "$FIXTURE_REPORT" > test-results/acceptance/playwright.json\nexit "$FIXTURE_EXIT"\n',
    );
    expect(Bun.spawnSync(['git', 'init', '--quiet'], { cwd: root }).exitCode).toBe(0);
    for (const [exitCode, errors, expected, changedFile] of [
      [0, [], 'pass'],
      [0, [], 'carried'],
      [0, [], 'pass', helpers[0]],
      [0, [], 'pass', helpers[1]],
      [1, [], 'fail'],
      [0, [{ message: 'Global teardown failed' }], 'fail'],
    ] as const) {
      if (changedFile) writeFileSync(join(root, changedFile), 'changed');
      const report = {
        errors,
        suites: [
          {
            title: '',
            specs: [{ title: 'fixture', tests: [{ projectName: 'fixture', status: 'expected', results: [] }] }],
          },
        ],
      };
      const run = Bun.spawnSync(
        [process.execPath, 'scripts/acceptance.ts', ...(exitCode || errors.length ? ['--all'] : []), '--no-build'],
        {
          cwd: root,
          env: { ...process.env, FIXTURE_REPORT: JSON.stringify(report), FIXTURE_EXIT: String(exitCode) },
        },
      );
      expect(run.exitCode).toBe(expected === 'fail' ? 1 : 0);
      const ledger = JSON.parse(readFileSync(join(root, 'test-results/acceptance/ledger.json'), 'utf8'));
      const results = JSON.parse(readFileSync(join(root, 'test-results/acceptance/results.json'), 'utf8'));
      expect(ledger['01'].status).toBe(expected === 'carried' ? 'pass' : expected);
      expect(results.results[0].status).toBe(expected);
      expect(results.results[0].problems.length).toBe(expected === 'fail' ? 1 : 0);
      const markdown = readFileSync(join(root, 'test-results/acceptance/report.md'), 'utf8');
      expect(markdown).toContain('Pass status covers automated checks only.');
      expect(markdown).toContain('unverified by this runner');
      expect(markdown).toContain(`- [ ] ${expected === 'carried' ? '01: ' : ''}Native fixture check`);
      expect(markdown).not.toContain('- [x]');
      expect(markdown).not.toContain('Owner checks:');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
