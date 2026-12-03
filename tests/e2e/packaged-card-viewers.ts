import { expect, type Page } from '@playwright/test';
import { canvasState, type CanvasNodeState } from '../../src/server/canvas-state.js';

// Stored board fixtures exercise the renderers independently of which node types an agent can author.
// The three viewers under regression are created over OAuth after the packaged server starts.
export function seedViewerBoard(directory: string) {
  canvasState.setWorkspaceRoot(directory);
  canvasState.loadFromDisk({ clearExisting: true });
  const board = canvasState.createBoard('Card viewer audit')!.id;
  const data = {
    markdown: { content: 'A field observation' },
    board: { boardId: board },
    context: { content: 'Field context' },
    status: { message: 'Field inspection' },
    ledger: { content: 'Observation registered' },
    trace: { resultSummary: '08:10 Cast off\n08:25 North buoy sighted\nVerified at noon.' },
    diff: { content: '-draft\n+approved' },
    prompt: { text: 'Inspect this field', status: 'pending' },
    response: { content: 'Field inspection complete' },
    group: { children: [] },
    html: { html: '<main><h2>Field report</h2></main>' },
    mermaid: { content: 'flowchart LR; A[Inspect] --> B[Approve]' },
    image: {
      src:
        'data:image/svg+xml,' +
        encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="teal"/></svg>',
        ),
    },
    webpage: { url: 'https://example.com/', description: 'Cached field reference' },
    file: { fileContent: 'Field file contents', content: 'field.txt', title: 'field.txt' },
  } satisfies Record<Exclude<CanvasNodeState['type'], 'graph' | 'json-render' | 'mcp-app'>, Record<string, unknown>>;
  canvasState.withBoard(board, () => {
    Object.entries(data).forEach(([type, display], i) => {
      canvasState.addNode({
        id: `sample-${type}`,
        type: type as keyof typeof data,
        data: { title: type, ...display },
        position: { x: (i % 4) * 420, y: 900 + Math.floor(i / 4) * 270 },
        size: { width: 390, height: 240 },
        zIndex: i,
        collapsed: false,
        pinned: false,
      });
    });
  });
  canvasState.close();
  return board;
}

export const appDocument = `<main style="color:var(--c-text);font:16px system-ui"><h2>Field instrument</h2><output>Starting</output></main><script>
addEventListener('message', e => { if (e.source === parent && e.data.method === 'ui/notifications/tool-input') document.querySelector('output').textContent = 'Reading received'; });
</script>`;

export async function checkViewerBoard(page: Page, out: string) {
  const card = (type: CanvasNodeState['type']) => page.locator(`.canvas-node[data-node-type="${type}"]`);
  const frame = (type: CanvasNodeState['type']) => card(type).frameLocator('iframe');
  await expect(frame('json-render').getByText('Field sample confirmed')).toBeVisible();
  await expect(frame('graph').locator('.recharts-bar-rectangle')).toHaveCount(2);
  await expect(frame('graph').locator('.recharts-bar-rectangle path').first()).toBeVisible();
  await expect(frame('mcp-app').getByText('Reading received')).toBeVisible();
  await expect(card('mcp-app').locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts');
  for (const type of ['graph', 'json-render', 'mcp-app'] as const)
    await card(type).screenshot({ path: `${out}/viewer-${type}.png` });
  await page.keyboard.press('f');
  for (const [type, marker] of Object.entries({
    markdown: 'A field observation',
    board: 'Card viewer audit',
    context: 'Field context',
    status: 'Field inspection',
    ledger: 'Observation registered',
    trace: '08:10 Cast off 08:25 North buoy sighted Verified at noon.',
    diff: 'approved',
    prompt: 'Inspect this field',
    response: 'Field inspection complete',
    group: 'Drop cards here',
    webpage: 'Cached field reference',
    file: 'Field file contents',
  } as const))
    await expect(
      card(type as CanvasNodeState['type'])
        .getByText(marker)
        .last(),
    ).toBeVisible();
  await expect(card('mermaid').locator('svg').getByText('Approve')).toBeVisible();
  await expect(card('response').getByText('Complete', { exact: true })).toBeVisible();
  for (const type of ['response', 'trace'] as const) await card(type).screenshot({ path: `${out}/viewer-${type}.png` });
  await expect(frame('html').getByRole('heading', { name: 'Field report' })).toBeVisible();
  await expect
    .poll(() =>
      card('image')
        .locator('img')
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBe(80);
  console.log(
    'All 18 packaged Box card types rendered; two chart bars, JSON text and MCP app tool-input notification verified',
  );
}
