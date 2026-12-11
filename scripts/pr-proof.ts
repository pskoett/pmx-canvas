#!/usr/bin/env bun
// Pull request proof: turns the `@proof` Playwright run into media and the PR's Proof comment.
//
//   bun scripts/pr-proof.ts collect
//     Reads test-results/proof/report.json (from `bun run test:proof`) and writes
//     test-results/proof/media/ (screenshots, an animated GIF and the WebM of each test),
//     media/manifest.json, and test-results/proof/proof.md for a local look.
//
//   bun scripts/pr-proof.ts structure <base-ref>
//     Runs after `collect`. Compares every Projections projection (.github/projections) between the
//     base ref and HEAD, draws the changed ones (at most two) into media/structure-<id>.png, enforces
//     the structural rules on the checkout, and writes media/structure.json.
//
//   bun scripts/pr-proof.ts body <manifest.json> <media-base-url> <run-url> < body.md > new-body.md
//     Replaces (or appends) the marked Proof section of a Markdown body; the publish workflow passes an
//     empty body and posts the result as the PR's Proof comment. It runs
//     this from the default branch and treats the manifest as untrusted data.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const ROOT = 'test-results/proof';
const START = '<!-- pr-proof:start -->';
const END = '<!-- pr-proof:end -->';
const MEDIA_NAME = /^[a-z0-9-]+\.(png|gif|webm)$/;

type Attachment = { name: string; contentType: string; path?: string; body?: string };
type Result = { status: string; attachments: Attachment[] };
type Suite = {
  suites?: Suite[];
  specs?: Array<{ title: string; file: string; tests: Array<{ projectName: string; results: Result[] }> }>;
};
type ProofTest = {
  title: string;
  project: string;
  file: string;
  status: string;
  screenshots: Array<{ caption: string; file: string }>;
  gif?: string;
  video?: string;
};

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'shot'
  );
}

function collect(): void {
  const media = join(ROOT, 'media');
  rmSync(media, { recursive: true, force: true });
  mkdirSync(media, { recursive: true });
  const tests: ProofTest[] = [];
  const report = JSON.parse(readFileSync(join(ROOT, 'report.json'), 'utf8')) as Suite;
  const walk = (suite: Suite): void => {
    for (const child of suite.suites ?? []) walk(child);
    for (const spec of suite.specs ?? []) {
      for (const run of spec.tests) {
        const result = run.results.at(-1);
        if (!result) continue;
        const prefix = String(tests.length + 1).padStart(2, '0');
        const test: ProofTest = {
          title: spec.title,
          project: run.projectName,
          file: `tests/e2e/${spec.file}`,
          status: result.status,
          screenshots: [],
        };
        for (const attachment of result.attachments) {
          if (attachment.contentType === 'image/png') {
            const caption = attachment.name === 'screenshot' ? 'Final state' : attachment.name;
            const file = `${prefix}-${String(test.screenshots.length + 1).padStart(2, '0')}-${slug(caption)}.png`;
            const bytes = attachment.body
              ? Buffer.from(attachment.body, 'base64')
              : attachment.path
                ? readFileSync(attachment.path)
                : null;
            if (!bytes) continue;
            writeFileSync(join(media, file), bytes);
            test.screenshots.push({ caption, file });
          } else if (attachment.name === 'video' && attachment.path && existsSync(attachment.path)) {
            test.video = `${prefix}-recording.webm`;
            writeFileSync(join(media, test.video), readFileSync(attachment.path));
            // GitHub plays only uploaded videos inline, so the comment shows an animated GIF.
            const gif = `${prefix}-recording.gif`;
            const ffmpeg = spawnSync('ffmpeg', [
              '-loglevel',
              'error',
              '-y',
              '-t',
              '60',
              '-i',
              attachment.path,
              '-vf',
              'fps=6,scale=720:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer',
              '-loop',
              '0',
              join(media, gif),
            ]);
            if (ffmpeg.status === 0) test.gif = gif;
            else process.stderr.write(`GIF conversion failed for ${spec.title}: ${ffmpeg.stderr}\n`);
          }
        }
        tests.push(test);
      }
    }
  };
  walk(report);
  writeFileSync(join(media, 'manifest.json'), `${JSON.stringify({ tests }, null, 2)}\n`);
  writeFileSync(join(ROOT, 'proof.md'), `${section(tests, 'media/', '')}\n`);
  const failed = tests.filter((test) => test.status !== 'passed').length;
  console.log(`Collected proof for ${tests.length} test(s), ${failed} not passed, into ${media}`);
}

type StructureProjection = { id: string; title: string; changes: number; image?: string };
type StructureRule = { projection: string; rule: string; description: string; passed: boolean; detail?: string };
type Structure = { base: string; projections: StructureProjection[]; rules: StructureRule[] };

// Projections whose diff a reviewer reads first; the comment draws at most two.
const DIAGRAM_ORDER = [
  'canvas-control-flow',
  'architecture',
  'canvas-controls',
  'typescript-public-api-pmx-canvas',
  'workspace-dependencies',
];
const MAX_DIAGRAMS = 2;

function projections(args: string[], enforcement = false): string {
  const run = spawnSync('projections', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (run.stderr) process.stderr.write(run.stderr);
  if (run.error) throw run.error;
  if (run.status !== 0 && !(enforcement && run.status === 1))
    throw new Error(`projections ${args[0]} failed (${run.status})`);
  return run.stdout;
}

function animateControlFlow(compare: string[], id: string, output: string): void {
  const framesDir = join(ROOT, 'control-flow-frames');
  rmSync(framesDir, { recursive: true, force: true });
  projections([...compare, '-p', id, '--focus', 'changes', '--width', '720', '--fps', '8', '--frames', framesDir]);
  const { frames } = JSON.parse(readFileSync(join(framesDir, 'frames.json'), 'utf8')) as {
    frames: Array<{ file: string; durationMs: number }>;
  };
  // Projections samples the viewer's forward and reverse playback. Keep the holds at both ends.
  const playlist = frames.map((f) => `file ${f.file}\nduration ${f.durationMs / 1000}`).join('\n');
  writeFileSync(join(framesDir, 'playback.txt'), `${playlist}\nfile ${frames.at(-1)!.file}\n`);
  const encoded = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'concat',
      '-safe',
      '1',
      '-i',
      'playback.txt',
      '-vf',
      'split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer',
      '-fps_mode',
      'vfr',
      '-loop',
      '0',
      resolve(output),
    ],
    { cwd: framesDir, stdio: 'inherit' },
  );
  if (encoded.status !== 0) throw new Error('Could not encode the control flow animation');
}

function structure(baseRef: string): void {
  const media = join(ROOT, 'media');
  mkdirSync(media, { recursive: true });
  rmSync(join(media, 'structure.json'), { force: true });
  const list = JSON.parse(projections(['list', '--json'])) as {
    invalid: unknown[];
    projections: Array<{ id: string; title: string }>;
  };
  if (list.invalid.length || !list.projections.length) throw new Error('Missing or invalid projection definitions');
  const compare = ['compare', `${baseRef}..HEAD`, '--trust', '--definition-revision', 'working-tree'];
  const found: StructureProjection[] = [];
  for (const { id, title } of list.projections) {
    const compared = JSON.parse(projections([...compare, '-p', id, '--json']));
    if (!Array.isArray(compared.comparison?.changes)) throw new Error(`Missing comparison for ${id}`);
    if ([compared.before, compared.after].some((side) => side?.provenance?.execution?.fidelity === 'approximate')) {
      throw new Error(`Only an approximate extraction was available for ${id}`);
    }
    found.push({ id, title, changes: compared.comparison.changes.length });
  }
  const changed = found
    .filter((p) => p.changes > 0)
    .sort((a, b) => rank(a.id) - rank(b.id))
    .slice(0, MAX_DIAGRAMS);
  for (const projection of changed) {
    if (projection.id === 'canvas-control-flow') {
      projection.image = `structure-${projection.id}.gif`;
      animateControlFlow(compare, projection.id, join(media, projection.image));
      continue;
    }
    const file = `structure-${projection.id}.png`;
    rmSync(join(media, file), { force: true });
    projections([
      ...compare,
      '-p',
      projection.id,
      '--focus',
      'changes',
      '--width',
      '960',
      '--scale',
      '2',
      '--png',
      join(media, file),
    ]);
    if (!existsSync(join(media, file))) throw new Error(`Missing diagram for ${projection.id}`);
    projection.image = file;
  }
  const enforced = JSON.parse(projections(['enforce', '--strict', '--trust', '--json'], true)) as {
    enforcement: string;
    projections: Array<{
      projection: string;
      results: Array<{
        rule: string;
        description: string;
        enforcement: string;
        outcome: string;
        violations: Array<{ message: string; location?: { path: string } }>;
      }>;
    }>;
  };
  const rules: StructureRule[] = enforced.projections.flatMap((p) =>
    p.results.map((r) => ({
      projection: p.projection,
      rule: r.rule,
      description: r.description,
      passed: r.enforcement === 'pass',
      detail:
        r.enforcement === 'pass'
          ? undefined
          : [r.outcome, r.violations[0]?.location?.path, r.violations[0]?.message].filter(Boolean).join(': '),
    })),
  );
  if (!rules.length || (enforced.enforcement !== 'pass' && rules.every((r) => r.passed)))
    throw new Error('Incomplete rule verdict');
  const result: Structure = { base: baseRef, projections: found, rules };
  writeFileSync(join(media, 'structure.json'), `${JSON.stringify(result, null, 2)}\n`);
  const failed = rules.filter((r) => !r.passed).length;
  console.log(`Structure: ${found.filter((p) => p.changes).length} projection(s) changed, ${failed} rule(s) failed`);
  if (enforced.enforcement !== 'pass' || failed) process.exitCode = 1;
}

function rank(id: string): number {
  const index = DIAGRAM_ORDER.indexOf(id);
  return index < 0 ? DIAGRAM_ORDER.length : index;
}

function structureLines(structure: Structure | undefined, media: (file?: string) => string | undefined): string[] {
  if (!structure) return ['', '### Structure', '', 'No structural verdict available. See the PR proof run.'];
  const lines = ['', '### Structure', ''];
  const failed = structure.rules.filter((r) => !r.passed).length;
  if (structure.rules.length) {
    lines.push(
      failed
        ? `**${failed} of ${structure.rules.length} structural rules failed.**`
        : `All ${structure.rules.length} structural rules pass.`,
      '',
    );
    for (const rule of structure.rules) {
      lines.push(
        `- ${rule.passed ? '✅' : '❌'} ${escape(rule.description || rule.rule)}${rule.detail ? ` (${escape(rule.detail)})` : ''}`,
      );
    }
    lines.push('');
  }
  const changed = structure.projections.filter((p) => p.changes > 0).sort((a, b) => rank(a.id) - rank(b.id));
  lines.push(
    changed.length
      ? `Changed: ${changed.map((p) => `${escape(p.title)} (${p.changes} changes)`).join(', ')}. Unchanged: ${
          structure.projections
            .filter((p) => !p.changes)
            .map((p) => escape(p.title))
            .join(', ') || 'none'
        }.`
      : `No change to ${structure.projections.map((p) => escape(p.title)).join(', ')}.`,
  );
  for (const projection of changed) {
    const url = media(projection.image);
    if (url) {
      lines.push(
        '',
        `**${escape(projection.title)}**`,
        '',
        `<img src="${url}" width="720" alt="${attribute(projection.title)} diff">`,
      );
    }
  }
  return lines;
}

function escape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[[\]`*_|]/g, '\\$&');
}

function attribute(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function section(tests: ProofTest[], base: string, runUrl: string, structure?: Structure): string {
  const run = runUrl ? `[the PR proof run](${runUrl})` : 'the PR proof run';
  const lines = [START, '## Proof'];
  lines.push(...structureLines(structure, (file) => (file && MEDIA_NAME.test(file) ? `${base}${file}` : undefined)));
  lines.push('', '### Behavior', '');
  if (tests.length === 0) {
    lines.push(
      `No test tagged \`@proof\` changed in this pull request, so ${run} recorded nothing. Tag the e2e test that proves the change with \`@proof\`.`,
    );
  } else {
    const failed = tests.filter((test) => test.status !== 'passed').length;
    const verdict = failed ? `**${failed} of ${tests.length} failed**` : `all ${tests.length} passed`;
    lines.push(`Recorded by ${run} from the \`@proof\` tests this pull request changed: ${verdict}.`);
    for (const test of tests) {
      const media = (file: string | undefined): string | undefined =>
        file && MEDIA_NAME.test(file) ? `${base}${file}` : undefined;
      lines.push(
        '',
        `#### ${test.status === 'passed' ? '✅' : '❌'} ${escape(test.title)} (${escape(test.project)})`,
        '',
        `\`${test.file.replace(/`/g, '')}\` ${test.status}`,
      );
      for (const shot of test.screenshots) {
        const url = media(shot.file);
        const alt = attribute(shot.caption);
        if (url) lines.push('', `**${escape(shot.caption)}**`, '', `<img src="${url}" width="720" alt="${alt}">`);
      }
      const gif = media(test.gif);
      const video = media(test.video);
      if (gif) {
        const alt = attribute(`Recording of ${test.title}`);
        lines.push('', '**Recording** (first 60 s)', '', `<img src="${gif}" width="720" alt="${alt}">`);
      }
      if (video) lines.push('', `[Full recording (WebM)](${video})`);
    }
  }
  lines.push(END);
  return lines.join('\n');
}

function body(manifestPath: string, base: string, runUrl: string): void {
  // The manifest comes from a run of PR code: keep only expected shapes and single-line text.
  const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as { tests?: unknown };
  const text = (value: unknown): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').slice(0, 200) : '');
  const tests: ProofTest[] = (Array.isArray(raw.tests) ? raw.tests : []).map((entry: Partial<ProofTest>) => ({
    title: text(entry.title),
    project: text(entry.project),
    file: text(entry.file),
    status: entry.status === 'passed' ? 'passed' : 'failed',
    screenshots: (Array.isArray(entry.screenshots) ? entry.screenshots : []).map((shot) => ({
      caption: text(shot?.caption),
      file: text(shot?.file),
    })),
    gif: text(entry.gif) || undefined,
    video: text(entry.video) || undefined,
  }));
  const structurePath = join(dirname(manifestPath), 'structure.json');
  let structure: Structure | undefined;
  if (existsSync(structurePath)) {
    try {
      const s = JSON.parse(readFileSync(structurePath, 'utf8')) as Partial<Structure>;
      if (
        !Array.isArray(s.rules) ||
        !s.rules.length ||
        s.rules.length > 40 ||
        !s.rules.every((r) => typeof r?.passed === 'boolean') ||
        !Array.isArray(s.projections) ||
        !s.projections.length ||
        s.projections.length > 20 ||
        !s.projections.every((p) => Number.isSafeInteger(p?.changes) && p.changes >= 0)
      ) {
        throw new Error('Invalid structural verdict');
      }
      structure = {
        base: text(s.base),
        projections: s.projections.map((p) => ({
          id: text(p?.id),
          title: text(p?.title),
          changes: p.changes,
          image: text(p?.image) || undefined,
        })),
        rules: s.rules.map((r) => ({
          projection: text(r?.projection),
          rule: text(r?.rule),
          description: text(r?.description),
          passed: r?.passed === true,
          detail: text(r?.detail),
        })),
      };
    } catch {
      console.error('Invalid structure.json; publishing behavior without a structural verdict');
    }
  }
  const current = readFileSync(0, 'utf8');
  const proof = section(tests, base, runUrl, structure);
  const start = current.indexOf(START);
  const end = current.indexOf(END);
  const next =
    start >= 0 && end > start
      ? `${current.slice(0, start)}${proof}${current.slice(end + END.length)}`
      : `${current.trimEnd()}\n\n${proof}\n`;
  process.stdout.write(next);
}

const [command, ...args] = process.argv.slice(2);
if (command === 'collect') collect();
else if (command === 'structure' && args.length === 1) structure(args[0]);
else if (command === 'body' && args.length === 3) body(args[0], args[1], args[2]);
else {
  console.error('usage: pr-proof.ts collect | structure <base-ref> | body <manifest.json> <media-base-url> <run-url>');
  process.exit(2);
}
