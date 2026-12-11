#!/usr/bin/env bun
// Pull request proof: turns the `@proof` Playwright run into media and the PR's Proof comment.
//
//   bun scripts/pr-proof.ts collect
//     Reads test-results/proof/report.json (from `bun run test:proof`) and writes
//     test-results/proof/media/ (screenshots, an animated GIF and the WebM of each test),
//     media/manifest.json, and test-results/proof/proof.md for a local look.
//
//   bun scripts/pr-proof.ts body <manifest.json> <media-base-url> <run-url> < body.md > new-body.md
//     Replaces (or appends) the marked Proof section of a Markdown body; the publish workflow passes an
//     empty body and posts the result as the PR's Proof comment. It runs
//     this from the default branch and treats the manifest as untrusted data.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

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

function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[[\]`*_|]/g, '\\$&');
}

function attribute(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function section(tests: ProofTest[], base: string, runUrl: string): string {
  const run = runUrl ? `[the PR proof run](${runUrl})` : 'the PR proof run';
  const lines = [START, '## Proof', ''];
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
        `### ${test.status === 'passed' ? '✅' : '❌'} ${escape(test.title)} (${escape(test.project)})`,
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
  const current = readFileSync(0, 'utf8');
  const proof = section(tests, base, runUrl);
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
else if (command === 'body' && args.length === 3) body(args[0], args[1], args[2]);
else {
  console.error('usage: pr-proof.ts collect | body <manifest.json> <media-base-url> <run-url>');
  process.exit(2);
}
