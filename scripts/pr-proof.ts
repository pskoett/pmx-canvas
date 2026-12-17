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
//
//   bun scripts/pr-proof.ts html <manifest.json> <pr-number> <head-sha> > proof.html
//     Embeds the same evidence for offline review and GitHub's PR Artifacts tab.
//   bun scripts/pr-proof.ts history <base> <head> > media/history.txt
//   bun scripts/pr-proof.ts timeline <manifest.json> <pr-number> <head-sha> > decisions.html
//     See docs/pr-decisions.md for the two optional public Git trailers.

import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

// Some embedded viewers allow inline images but not video. Encode only in the read-only job.
function animatedPreview(video: string): void {
  const preview = video.replace(/\.webm$/, '.webp');
  const result = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-i',
      video,
      '-t',
      '60',
      '-vf',
      'fps=5,scale=640:-2',
      '-c:v',
      'libwebp_anim',
      '-quality',
      '65',
      '-loop',
      '0',
      preview,
    ],
    { stdio: 'inherit' },
  );
  if (result.status !== 0) rmSync(preview, { force: true });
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
            animatedPreview(join(media, test.video));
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
  // Keep the looping GIF in the comment. The report can use a smaller, seekable video.
  const video = output.replace(/\.gif$/, '.webm');
  const player = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-y', '-i', output, '-pix_fmt', 'yuv420p', '-c:v', 'libvpx-vp9', '-crf', '24', '-b:v', '0', video],
    { stdio: 'inherit' },
  );
  if (player.status !== 0) rmSync(video, { force: true });
  else animatedPreview(video);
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

function readProof(manifestPath: string) {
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
  return { tests, structure };
}

function body(manifestPath: string, base: string, runUrl: string): void {
  const { tests, structure } = readProof(manifestPath);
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

// The privileged publisher builds its own document. Only escaped text and bounded, inline
// media cross from the PR run. Never publish HTML supplied by the pull request.
function html(manifestPath: string, number: string, sha: string): string {
  const { tests, structure } = readProof(manifestPath);
  let remaining = 5_500_000;
  const missing = '<p>Preview unavailable. Check the Proof comment or run for the original.</p>';
  function media(file: string | undefined, label: string): string | undefined {
    if (!file || !/^[a-z0-9-]+\.(png|gif|webm|webp)$/.test(file)) return;
    const path = join(dirname(manifestPath), file);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile() || 4 * Math.ceil(stat.size / 3) > remaining) return;
    const data = readFileSync(path).toString('base64');
    remaining -= data.length;
    if (file.endsWith('.webm'))
      return `<video controls playsinline preload="auto" src="data:video/webm;base64,${data}"></video>`;
    const type = file.split('.')[1];
    return `<img alt="${attribute(label)}" src="data:image/${type};base64,${data}">`;
  }
  function playback(video: string | undefined, gif: string | undefined, title: string): string {
    const preview = video?.endsWith('.webm') ? media(video.replace(/\.webm$/, '.webp'), title) : undefined;
    const player = media(video, title);
    const fallback = preview ?? media(gif, title);
    return `<div class="playback">${player ?? ''}${fallback ? `${fallback}<p>Animated preview · up to 60 seconds</p>` : missing}</div>`;
  }
  const rules = structure?.rules ?? [];
  const changed = structure?.projections.filter((p) => p.changes) ?? [];
  const verdict = (items: boolean[]) => {
    const passed = items.filter(Boolean).length;
    return `<strong class="${passed === items.length ? 'pass' : 'fail'}">${passed} of ${items.length} passed</strong>`;
  };
  const diagrams = changed
    .map((p) => {
      const diagram =
        p.image === 'structure-canvas-control-flow.gif'
          ? playback('structure-canvas-control-flow.webm', p.image, p.title)
          : media(p.image, p.title);
      return `<details open><summary>${attribute(p.title)} · ${p.changes} ${p.changes === 1 ? 'change' : 'changes'}</summary>
    ${p.image ? (diagram ?? missing) : '<p>No diagram captured.</p>'}</details>`;
    })
    .join('');
  const cases = tests
    .map(
      (test, index) => `<details name="case" ${index === 0 ? 'open' : ''}>
    <summary><strong class="${test.status}">${test.status}</strong> ${attribute(test.title)}</summary>
    <p>${attribute(test.project)} · ${attribute(test.file)}</p>
    ${test.video || test.gif ? playback(test.video, test.gif, test.title) : ''}
    <div class="shots">${test.screenshots.map((shot) => `<figure>${media(shot.file, shot.caption) ?? missing}<figcaption>${attribute(shot.caption)}</figcaption></figure>`).join('')}</div>
  </details>`,
    )
    .join('');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>PMX Canvas · Proof #${attribute(number)}</title><style>
  *{box-sizing:border-box}body{margin:0 auto;padding:clamp(14px,4vw,36px);max-width:1000px;background:#f5f7fa;color:#1d2a3c;font:15px/1.5 system-ui;overflow-wrap:anywhere}
  header,h2{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}header{font-weight:600;color:#526276}
  h1{font-size:28px;margin:8px 0}h2{font-size:18px;margin:24px 0 10px}code{font-size:13px}
  details{background:white;border:1px solid #d9dfe8;border-radius:10px;margin:6px 0;padding:0 16px}summary{cursor:pointer;padding:14px 0;font-weight:600}
  summary::marker{color:#687b96}strong{font-size:13px;margin-right:6px}p,figcaption{color:#526276;font-size:13px;margin:0 0 12px}
  .pass,.passed{color:#0e7150}.fail,.failed{color:#b42936}img,video{display:block;width:100%;max-height:65vh;object-fit:contain;margin:0 auto 12px;border-radius:6px;background:#eff2f7}
  .shots{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:12px}figure{margin:0}img{cursor:zoom-in}figure:has(.large){grid-column:1/-1}img.large{max-height:none;cursor:zoom-out}
  .playback video:not(.ready),.playback video.ready ~ *{display:none}
  </style><body><header>PMX Canvas <code>PR #${attribute(number)} · ${attribute(sha.slice(0, 8))}</code></header>
  <h1>Pull request proof</h1>
  <h2>Structure ${rules.length ? verdict(rules.map((r) => r.passed)) : ''}</h2>
  ${structure ? diagrams || '<p>Projections found no structural changes.</p>' : '<p>No structural verdict available. Check the proof run.</p>'}
  ${
    structure
      ? `<details ${rules.some((r) => !r.passed) ? 'open' : ''}><summary>Structural rules and projections</summary>
    ${rules.map((r) => `<p><strong class="${r.passed ? 'pass' : 'fail'}">${r.passed ? 'Passed' : 'Failed'}</strong> ${attribute(r.description || r.rule)} ${attribute(r.detail || '')}</p>`).join('')}
    <p>Compared: ${structure.projections.map((p) => attribute(p.title)).join(', ')}</p></details>`
      : ''
  }
  <h2>Browser tests ${tests.length ? verdict(tests.map((t) => t.status === 'passed')) : ''}</h2>
  ${cases || '<p>No changed @proof tests were recorded.</p>'}
  <script>document.querySelectorAll('video').forEach(video=>{
    const update=()=>video.classList.toggle('ready',!video.error && video.readyState>=2);
    video.onloadeddata=video.onerror=update;
    update();
  });
  document.querySelectorAll('img').forEach(img=>{img.onclick=()=>img.classList.toggle('large')});
  document.querySelectorAll('details').forEach(d=>d.ontoggle=()=>{if(!d.open)d.querySelector('video')?.pause()})</script></body></html>`;
}

function history(base: string, head: string) {
  // Git quotes line breaks in paths. NUL separates fields, including empty trailers.
  const format =
    '%x00%H%x00%cI%x00%s%x00%(trailers:key=Decision-By,valueonly,unfold)%x00%(trailers:key=Decision-Why,valueonly,unfold)%x00';
  const result = spawnSync(
    'git',
    [
      'log',
      '--no-merges',
      '--topo-order',
      '--reverse',
      '--name-only',
      `--format=${format}`,
      '--end-of-options',
      `${base}..${head}`,
      '--',
    ],
    { stdio: 'inherit' },
  );
  if (result.status !== 0) throw new Error('Could not read PR history');
}

function timeline(manifestPath: string, number: string, sha: string) {
  const { tests, structure } = readProof(manifestPath);
  const path = join(dirname(manifestPath), 'history.txt');
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 8_000_000) throw new Error('Invalid PR history');
  const fields = readFileSync(path, 'utf8').split('\0');
  if (fields[0] || (fields.length - 1) % 6) throw new Error('Incomplete PR history');
  const repo = `https://github.com/${attribute(process.env.GITHUB_REPOSITORY ?? 'pskoett/pmx-canvas')}`;
  const roles = new Map([
    ['author', 'Author request'],
    ['agent', 'Agent choice'],
    ['approved', 'Author approved'],
    ['correction', 'Author correction'],
  ]);
  const rows: string[] = [];
  const available = new Set(['all']);
  const total = (fields.length - 1) / 6;
  for (let i = 1; i < fields.length && rows.length < 200; i += 6) {
    const [oid, time, subject, by, why, paths] = fields.slice(i, i + 6).map((value) => value.trim());
    if (!/^[a-f0-9]{40}$/.test(oid)) throw new Error('Invalid commit ID');
    const role = roles.has(by) ? by : 'unknown';
    available.add(role);
    if (!why) available.add('missing');
    const files = paths ? paths.split('\n') : [];
    const text = (value: string, limit: number) =>
      attribute(value.length > limit ? `${value.slice(0, limit)}…` : value);
    rows.push(`<li class="${role} ${why ? '' : 'missing'}" data-step="${rows.length + 1}"><details>
      <summary><span class="meta"><b>${roles.get(role) ?? 'Unattributed'}</b> ${text(time, 32)} · ${oid.slice(0, 8)}</span>
      <strong>${text(subject, 240) || 'Untitled commit'}</strong>${text(why, 700) || 'No rationale recorded.'}</summary>
      <div class="files"><a href="${repo}/commit/${oid}">View commit</a> · ${files.length} changed ${files.length === 1 ? 'file' : 'files'}
      ${files
        .slice(0, 10)
        .map((file) => `<code>${text(file, 160)}</code>`)
        .join('')}${files.length > 10 ? 'See commit for all files.' : ''}</div>
    </details></li>`);
  }
  const filters = [['all', 'All'], ...roles, ['unknown', 'Unattributed'], ['missing', 'Missing rationale']];
  const verdict = (checks: boolean[], empty: string) =>
    checks.length ? `${checks.filter(Boolean).length}/${checks.length} passed` : empty;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Decision timeline · PR #${attribute(number)}</title><style>
  *{box-sizing:border-box}body{margin:0;background:#f6f8fa;color:#162338;font:15px/1.5 system-ui,sans-serif;--card:white;--line:#ced8e3;--muted:#526379;--blue:#145eb6;--violet:#7746b0}
  @media(prefers-color-scheme:dark){body{background:#0b1421;color:#edf4ff;--card:#111f31;--line:#354962;--muted:#adbed3;--blue:#82c2ff;--violet:#c5a4ff}}
  main{max-width:920px;margin:auto;padding:clamp(14px,4vw,36px)}h1{letter-spacing:-.04em;margin:12px 0 0}a,b{color:var(--blue)}.agent b{color:var(--violet)}p{margin:6px 0 16px}
  header,.meta,.tools,footer,.files{font-size:13px;color:var(--muted)}header,.tools,nav{display:flex;flex-wrap:wrap;align-items:center;gap:6px;justify-content:space-between}nav{justify-content:flex-start;margin:12px 0}
  label,button,input,details{font:inherit;color:inherit;border:1px solid var(--line);background:var(--card);border-radius:10px}input[type=search]{width:100%;padding:12px}label,button{cursor:pointer;padding:7px 11px;border-radius:20px;font-size:13px;font-weight:600;position:relative}
  label input{position:absolute;opacity:0;inset:0;width:100%;height:100%;margin:0;cursor:pointer}label:has(:checked){background:var(--blue);color:var(--card)}label:has(:focus-visible),:focus-visible{outline:3px solid var(--blue);outline-offset:2px}
  ol{list-style:none;padding-left:34px}li{position:relative;padding-bottom:12px}li:before{position:absolute;content:'';left:-20px;top:0;bottom:0;border-left:2px solid var(--line)}li:after{content:attr(data-step);position:absolute;left:-34px;top:14px;border:1px solid var(--line);background:var(--card);color:var(--blue);width:28px;height:28px;display:grid;place-items:center;border-radius:50%;font:600 12px monospace}
  summary{padding:14px 34px 14px 16px;cursor:pointer;position:relative;list-style:none}summary::-webkit-details-marker{display:none}summary:after{content:'+';position:absolute;right:12px;top:10px;font-size:22px}details[open] summary:after{content:'−'}summary strong,code{display:block;margin:4px 0}summary strong{font-size:17px}b{margin-right:8px}details,footer{overflow-wrap:anywhere}.files,footer{border-top:1px solid var(--line);padding:12px 16px}
  ${filters
    .slice(1)
    .map(([id]) => `main:has(#${id}:checked) li:not(.${id})`)
    .join(',')}{display:none}
  </style><main><header><a href="${repo}/pull/${attribute(number)}">PR #${attribute(number)}</a> ${attribute(sha.slice(0, 8))}</header>
  <h1>Decision timeline</h1><p>Attribution and reasons come from commit notes. Expand a commit to see its files.</p>
  <form><input hidden type="search" placeholder="Search decisions, reasons, files or commits…" aria-label="Search timeline"><span id="hint">Use Find in page to search.</span>
  <nav aria-label="Filter commits">${filters
    .filter(([id]) => available.has(id))
    .map(
      ([id, label]) =>
        `<label><input type="radio" name="filter" id="${id}" ${id === 'all' ? 'checked' : ''}>${label}</label>`,
    )
    .join('')}</nav>
  <div class="tools"><output aria-live="polite">${rows.length} commits in timeline</output><button type="reset">Clear filters</button></div></form>
  ${total > rows.length ? `<p>Showing the first ${rows.length} of ${total} commits.</p>` : ''}
  <ol>${rows.join('')}</ol><p id="empty" ${total ? 'hidden' : ''}>${total ? 'No matching commits. Clear filters to see all entries.' : 'No non-merge commits in this range.'}</p>
  <footer><strong>Proof at this head</strong> · Playwright: ${verdict(
    tests.map((t) => t.status === 'passed'),
    'No changed @proof tests',
  )} · Projections: ${verdict(structure?.rules.map((r) => r.passed) ?? [], 'No verdict')}
  ${tests
    .filter((t) => t.status !== 'passed')
    .map((t) => `<div>Failed: ${attribute(t.title)}</div>`)
    .join('')}
  ${
    structure?.projections
      .filter((p) => p.changes)
      .map((p) => `<div>${attribute(p.title)}: ${p.changes} changes</div>`)
      .join('') ?? ''
  }
  <p>Commit order excludes merges. Labels are self-reported. CI reads no session transcript and makes no model calls.</p></footer></main>
  <script>
  const form=document.querySelector('form'),query=form.querySelector('input'),rows=[...document.querySelectorAll('li')];
  const index=rows.map(row=>(row.textContent+' '+row.querySelector('a').pathname).toLowerCase());
  function filter(){
    const words=query.value.toLowerCase().trim().split(/\\s+/).filter(Boolean);
    let count=0;
    rows.forEach((row,i)=>{
      row.hidden=!words.every(word=>index[i].includes(word));
      if(row.getClientRects().length)count++;
      row.firstElementChild.open=words.length>0&&!row.hidden;
    });
    document.querySelector('output').textContent=count+' of '+rows.length+' commits';
    document.querySelector('#empty').hidden=count>0;
  }
  form.oninput=filter;form.onreset=()=>requestAnimationFrame(filter);form.onsubmit=e=>e.preventDefault();
  document.querySelector('#hint').hidden=true;query.hidden=false;filter();
  </script></html>`;
}

const [command, ...args] = process.argv.slice(2);
if (command === 'collect') collect();
else if (command === 'structure' && args.length === 1) structure(args[0]);
else if (command === 'body' && args.length === 3) body(args[0], args[1], args[2]);
else if (command === 'html' && args.length === 3) process.stdout.write(html(args[0], args[1], args[2]));
else if (command === 'history' && args.length === 2) history(args[0], args[1]);
else if (command === 'timeline' && args.length === 3) process.stdout.write(timeline(args[0], args[1], args[2]));
else {
  console.error(
    'usage: pr-proof.ts collect | structure <base-ref> | body <manifest.json> <media-base-url> <run-url> | history <base> <head> | html|timeline <manifest.json> <pr-number> <head-sha>',
  );
  process.exit(2);
}
