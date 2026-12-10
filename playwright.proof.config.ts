import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// Pull request proof (`bun run test:proof`): only tests tagged `@proof`, each recorded on video with a
// final screenshot. scripts/pr-proof.ts turns the JSON report into the PR's "Proof" section.
export default defineConfig({
  ...base,
  grep: /@proof/,
  retries: 0,
  outputDir: 'test-results/proof/playwright',
  reporter: [['list'], ['json', { outputFile: 'test-results/proof/report.json' }]],
  use: { ...base.use, video: 'on', screenshot: 'on' },
});
