import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function render() {
  const result = Bun.spawnSync(['bun', 'scripts/pr-proof.ts', 'html', join(dir, 'manifest.json'), '42', 'abcdef1234']);
  expect(result.exitCode).toBe(0);
  return result.stdout.toString();
}

test('HTML proof embeds only local evidence and reports failures as text', () => {
  dir = mkdtempSync(join(tmpdir(), 'proof-'));
  const screenshots = ['a.png', '../outside.png', 'link.png', 'large.png', 'missing.png'].map((file) => ({
    file,
    caption: '"><script>bad()</script>',
  }));
  writeFileSync(
    join(dir, 'manifest.json'),
    JSON.stringify({ tests: [{ title: '<b>test</b>', status: 'failed', screenshots, video: 'b.webm' }] }),
  );
  writeFileSync(
    join(dir, 'structure.json'),
    JSON.stringify({
      projections: [{ title: 'Flow', changes: 2, image: 'structure-canvas-control-flow.gif' }],
      rules: [{ passed: false, detail: '<b>failure</b>' }],
    }),
  );
  writeFileSync(join(dir, 'a.png'), 'image');
  writeFileSync(join(dir, 'b.webm'), 'recording');
  writeFileSync(join(dir, 'b.webp'), 'preview');
  writeFileSync(join(dir, 'structure-canvas-control-flow.webm'), 'diagram');
  writeFileSync(join(dir, 'structure-canvas-control-flow.gif'), 'gif');
  symlinkSync(join(dir, 'a.png'), join(dir, 'link.png'));
  writeFileSync(join(dir, 'large.png'), '');
  truncateSync(join(dir, 'large.png'), 6_000_000);
  const html = render();
  expect(html).toContain('/pull/42">PR #42</a><code>abcdef12');
  expect(html).toContain('1 changed projection · 1 browser test');
  expect(html).toContain('&lt;b&gt;failure&lt;/b&gt;');
  expect(html).not.toContain('<script>bad');
  expect(html.match(/✕ 0\/1 passed/g)).toHaveLength(2);
  expect(html.match(/data:image\/png;base64,aW1hZ2U=/g)).toHaveLength(1);
  expect(html.match(/data:video\/webm;base64,/g)).toHaveLength(2);
  expect(html).toContain('data:image/webp;base64,cHJldmlldw==');
  expect(html).toContain('data:image/gif;base64,Z2lm');
  expect(html.match(/Preview unavailable/g)).toHaveLength(4);
});

test('a small GIF still plays when the recording exceeds the report budget', () => {
  dir = mkdtempSync(join(tmpdir(), 'proof-'));
  writeFileSync(join(dir, 'manifest.json'), '{"tests":[{"video":"big.webm","gif":"small.gif"}]}');
  writeFileSync(join(dir, 'big.webm'), '');
  truncateSync(join(dir, 'big.webm'), 6_000_000);
  writeFileSync(join(dir, 'small.gif'), 'gif');
  expect(render()).toContain('data:image/gif;base64,Z2lm');
});

test('empty behavior and missing structure do not imply a pass', () => {
  dir = mkdtempSync(join(tmpdir(), 'proof-'));
  writeFileSync(join(dir, 'manifest.json'), '{"tests":[]}');
  const html = render();
  expect(html).toContain('No structural verdict');
  expect(html).toContain('No changed @proof tests');
  expect(html).not.toContain('0/0 passed');
});

test('proof opens the first failure while preserving the order of the recorded cases', () => {
  dir = mkdtempSync(join(tmpdir(), 'proof-'));
  const tests = ['passed', 'failed', 'failed'].map((status, i) => ({ status, title: `Case ${i}` }));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ tests }));
  const html = render();
  expect(html).toContain('✕ 1/3 passed');
  expect(html.match(/<details name="case" open>/g)).toHaveLength(1);
  expect(html).toMatch(/Case 0.*<details name="case" open>.*Case 1.*Case 2/s);
});

test('decision timeline uses only explicit public notes from the PR range and the head proof', () => {
  dir = mkdtempSync(join(tmpdir(), 'proof-'));
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], {
      cwd: dir,
    });
    expect(result.exitCode).toBe(0);
  };
  git('init', '-q');
  git('commit', '--allow-empty', '-m', 'Outside range');
  writeFileSync(join(dir, 'report.ts'), '');
  git('add', 'report.ts');
  git('commit', '-m', 'Show <report>\n\nUnrelated body\n\nDecision-By: agent\nDecision-Why: A & B\nOther: omitted');
  git('commit', '--allow-empty', '-m', 'Ordinary commit');
  const script = join(process.cwd(), 'scripts/pr-proof.ts');
  writeFileSync(join(dir, 'manifest.json'), '{"tests":[{"title":"<failed>","status":"failed"}]}');
  const renderTimeline = () => {
    const result = Bun.spawnSync(['bun', script, 'timeline', 'manifest.json', '42', 'HEAD', 'HEAD~2'], { cwd: dir });
    expect(result.exitCode).toBe(0);
    return result.stdout.toString();
  };
  const html = renderTimeline();
  expect(html).not.toMatch(/Outside range|Unrelated body|omitted|test@example/);
  writeFileSync(join(dir, 'history.txt'), 'Decision-By: approved');
  truncateSync(join(dir, 'history.txt'), 8_000_001);
  expect(renderTimeline()).toBe(html);
  expect(html).toMatch(
    /Agent choice.*Show &lt;report&gt;.*A &amp; B.*report.ts.*Unattributed.*Ordinary commit.*No rationale recorded/s,
  );
  expect(html).toContain('Failed: &lt;failed&gt;');
  expect(html).toContain('2 commits · 1 with rationale');
  expect(html).toContain('Missing rationale<small>1</small>');
  expect(html).toContain('✕ 0/1 passed');
  expect(html).toContain('Projections</b> No verdict');
  expect(html).not.toMatch(/<link |<script src=|<img src=/);
});
