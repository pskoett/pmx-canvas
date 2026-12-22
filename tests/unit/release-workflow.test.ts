import { expect, test } from 'bun:test';

interface Workflow {
  jobs: { publish: { steps: Array<{ name?: string; if?: string }> } };
}

test('PR proof publishes artifacts without posting comments or pushing media', async () => {
  const source = await Bun.file('.github/workflows/pr-proof-publish.yml').text();
  const workflow = Bun.YAML.parse(source) as {
    permissions: Record<string, string>;
    jobs: { publish: { steps: Array<{ run?: string }> } };
  };
  expect(workflow.permissions).toEqual({ contents: 'write', 'pull-requests': 'write', actions: 'read' });
  expect(source).not.toContain('PR_PROOF_TOKEN');
  const commands = workflow.jobs.publish.steps.map((step) => step.run).join('\n');
  expect(commands).toContain('/artifacts/attachment-uploads');
  expect(commands).toContain('upload_token=');
  expect(commands).not.toMatch(/gh (?:pr|issue) comment|\/comments\b|git push/);
  for (const artifact of ['PR%20proof', 'Decision%20timeline', 'Recordings']) {
    expect(commands.split('\n').some((line) => line.includes('-X PUT') && line.includes(`/${artifact}`))).toBe(true);
  }
});

test('only a version tag push can publish, and both tag checks gate it', async () => {
  const workflow = Bun.YAML.parse(await Bun.file('.github/workflows/publish.yml').text()) as Workflow;
  const steps = workflow.jobs.publish.steps;
  const publish = steps.find((step) => step.name === 'Publish to npm')!;
  const permits = (condition: string, event: string, ref: string, dryRun?: boolean): boolean =>
    Boolean(
      new Function(
        'github',
        'inputs',
        'startsWith',
        `return (${condition.replaceAll('inputs.dry-run', "inputs['dry-run']")});`,
      )({ event_name: event, ref }, { 'dry-run': dryRun }, (value: string, prefix: string) => value.startsWith(prefix)),
    );
  for (const ref of ['refs/heads/main', 'refs/tags/v0.13.0', 'refs/tags/other']) {
    for (const dryRun of [undefined, false, true]) {
      expect(permits(publish.if!, 'workflow_dispatch', ref, dryRun), `manual ${ref}, dry-run=${dryRun}`).toBe(false);
    }
    const shouldPublish = ref === 'refs/tags/v0.13.0';
    expect(permits(publish.if!, 'push', ref)).toBe(shouldPublish);
    if (!shouldPublish) continue;
    for (const name of [
      'Verify tag matches package.json version',
      'Verify the tagged commit passed the Test workflow',
    ]) {
      const check = steps.find((step) => step.name === name)!;
      expect(steps.indexOf(check)).toBeLessThan(steps.indexOf(publish));
      expect(permits(check.if!, 'push', ref)).toBe(true);
      // An explicit success()/always() override could publish after a failed check.
      expect(publish.if).not.toMatch(/always\(|failure\(|cancelled\(/);
    }
  }
});

test('Windows unit CI keeps its filesystem budget without temporary tracing', async () => {
  const workflow = Bun.YAML.parse(await Bun.file('.github/workflows/test.yml').text()) as {
    jobs: Record<string, { steps?: Array<{ name?: string; run?: string; env?: Record<string, string> }> }>;
  };
  const steps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
  const windows = steps.find((step) => step.name === 'Unit tests (Windows filesystem budget)')!;
  expect(windows.run).toBe('bun test tests/unit --timeout 30000');
  expect(windows.env?.PMX_PERSISTENCE_TRACE).toBeUndefined();
});
