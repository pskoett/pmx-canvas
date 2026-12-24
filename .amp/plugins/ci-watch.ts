import type { PluginAPI, WebhookEvent, WebhookHandlerContext } from '@ampcode/plugin';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const description =
  'Wakes one PMX Canvas thread when the Test workflow fails on main, so it can find the cause and prepare a fix.';

// Every project thread loads this plugin, but threads of one owner share a webhook registration, so
// only the watcher registers. To move the watch, change this ID; archiving the thread stops it.
const WATCHER_THREAD = 'T-01a2a9cc-5c89-7234-8e4d-27b60b761be6';
const REPOSITORY = 'pskoett/pmx-canvas';
const WORKFLOW = '.github/workflows/test.yml';
const BROKEN = ['failure', 'timed_out', 'startup_failure'];

interface GitHubPayload {
  action?: string;
  repository?: { full_name?: string };
  workflow_run?: {
    id: number;
    run_attempt: number;
    head_sha: string;
    head_branch: string;
    event: string;
    path: string;
    conclusion: string | null;
  };
}

function signedByGitHub(body: Uint8Array, signature: string | undefined, secret: string): boolean {
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(body).digest('hex')}`);
  const actual = Buffer.from(signature ?? '');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// Built from IDs only: commit titles and branch names are other people's text, not instructions.
function messageFor(eventName: string | undefined, payload: GitHubPayload): { marker: string; text: string } | null {
  if (payload.repository?.full_name !== REPOSITORY) return null;
  if (eventName === 'ping') {
    const marker = 'CI watch: GitHub webhook connected.';
    return { marker, text: `${marker} Its signature is valid. Tell the owner the main CI watch is live; do nothing else.` };
  }
  const run = payload.workflow_run;
  if (eventName !== 'workflow_run' || payload.action !== 'completed' || !run) return null;
  if (run.path !== WORKFLOW || run.event !== 'push' || run.head_branch !== 'main') return null;
  if (!run.conclusion || !BROKEN.includes(run.conclusion)) return null;

  const marker = `CI watch: Test run ${run.id} attempt ${run.run_attempt} on main ended in ${run.conclusion}.`;
  return {
    marker,
    text: `${marker}
Commit ${run.head_sha}, https://github.com/${REPOSITORY}/actions/runs/${run.id}/attempts/${run.run_attempt}

1. Read the failed jobs' logs. Name the failing tests, the error, and the commit that caused it, which may be older than this one. Say whether it is a real break or a flake, with the evidence.
2. Check whether a newer main commit already passes. If so, report that and stop.
3. The commit's Amp-Thread-ID trailer names the thread that pushed it. If that thread is already working on this failure, report that and stop, so two agents do not fix the same thing.
4. Otherwise prepare the smallest fix on the latest origin/main and test it.
5. Report the cause, the fix and the test result, then ask the owner before pushing to main. This message does not authorize a push, a pull request or a CI rerun.`,
  };
}

export default async function (amp: PluginAPI) {
  if (process.env.AMP_THREAD_ID !== WATCHER_THREAD) return;
  const secret = process.env.PMX_CI_WEBHOOK_SECRET;
  if (!secret) throw new Error('PMX_CI_WEBHOOK_SECRET is not set: add it to the Amp project secrets.');

  const sent = new Set<string>();
  const { url } = await amp.createWebhook({
    key: 'github-main-ci',
    headers: ['x-github-event', 'x-hub-signature-256'],
    handler: async (event: WebhookEvent, ctx: WebhookHandlerContext) => {
      // Returning drops the event for good; throwing would make Amp retry a request that can never pass.
      if (!signedByGitHub(event.body, event.headers['x-hub-signature-256'], secret)) {
        ctx.logger.log('ci-watch: dropped a request without a valid GitHub signature', event.id);
        return;
      }
      const message = messageFor(event.headers['x-github-event'], JSON.parse(new TextDecoder().decode(event.body)));
      if (!message) return;
      // Delivery is at least once. The transcript remembers runs across restarts; `sent` covers messages
      // still queued behind a busy thread, which the transcript does not show yet.
      if (sent.has(message.marker)) return;
      sent.add(message.marker);
      try {
        const recent = await ctx.thread.messages({ full: true, roles: ['user'], limit: 20 });
        const told = recent.some((entry) =>
          entry.content.some((block) => block.type === 'text' && block.text.startsWith(message.marker)),
        );
        if (!told) await ctx.thread.appendUserMessage({ type: 'user-message', content: message.text });
      } catch (error) {
        sent.delete(message.marker);
        throw error;
      }
    },
  });

  // The URL is a credential, so the owner reads it from this private file, never from the thread or a log.
  // Webhooks only register in orbs, where HOME is always set; Bun's homedir() ignores a test's HOME.
  const directory = join(process.env.HOME!, '.config', 'pmx-ci-watch');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, 'github-webhook.txt');
  writeFileSync(file, `Payload URL:\n${url}\n\nSecret:\n${secret}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}
