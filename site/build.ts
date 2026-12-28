import { basename } from 'node:path';
import { buildJsonRenderViewerHtml } from '../src/json-render/server.js';
import { buildWorkboardSpec } from '../src/server/workboard.js';

// Same Focus Field geometry as the plugin, with Daylight paper and accent ink.
const mark = await Bun.file('docs/design/PluginLogo.svg').text();
await Bun.write('dist/pages/mark.svg', mark.replace('#081524', '#F6F7F9').replaceAll('#4BBCFF', '#1A7ABF'));

const models = [...new Bun.Glob('*.glb').scanSync('dist/pages')];
const sizes = Object.fromEntries(models.map((file) => [file, Bun.file(`dist/pages/${file}`).size]));
const { outputs } = await Bun.build({
  entrypoints: ['site/demo.tsx'],
  outdir: 'dist/pages',
  minify: true,
  splitting: true,
  naming: { entry: '[name]-[hash].[ext]', chunk: 'chunks/[name]-[hash].[ext]' },
  define: {
    MODEL_SIZES: JSON.stringify(sizes),
    SURFACE_THEME: JSON.stringify(await Bun.file('dist/canvas/surface-theme.css').text()),
  },
});
// Point the preload and script at the same build, even on a return visit.
const entry = outputs.find((file) => file.kind === 'entry-point')!;
const html = await Bun.file('site/index.html').text();
await Bun.write('dist/pages/index.html', html.replaceAll('./demo.js', `./${basename(entry.path)}`));

// Show the same status columns as Canvas, without a live session or a write channel.
const task = { nodeIds: [], createdAt: '2026-08-03', updatedAt: '2026-08-04', source: null };
const workboard = await buildJsonRenderViewerHtml({
  title: 'Work Board',
  theme: 'daylight',
  spec: buildWorkboardSpec([
    {
      ...task,
      id: 'sites',
      status: 'in-progress',
      agentId: 'Scout',
      title: 'Find poster sites',
      detail: 'Six stations confirmed. Two left to check.',
    },
    {
      ...task,
      id: 'quotes',
      status: 'done',
      agentId: 'Buyer',
      title: 'Get print quotes',
      detail: '100 A2 posters. Both quotes include delivery.',
    },
  ]),
});
// The example is much narrower than a full-size board. Keep both reports in view.
await Bun.write(
  'dist/pages/workboard.html',
  workboard.replace(
    '</head>',
    `<style>
      .pmx-viewer-root > .grid { min-height: calc(100vh - 24px) }
      [data-slot=card] { flex: 1; padding-block: 14px; gap: 8px; font-size: 15px }
      [data-slot=card-header], [data-slot=card-content] { padding-inline: clamp(8px, 3vw, 16px) }
      [data-slot=badge] { padding: 0; font-size: 13px; color: var(--c-agent) }
      [data-slot=badge]::before { content: '✧' }
      h4, p { font-size: 14px; line-height: 1.3 }
    </style></head>`,
  ),
);

// Bake the workbench's graph document into Pages. The host supplies the two
// per-frame tokens when it mounts the viewer and sends the live worksheet.
const graph = await buildJsonRenderViewerHtml({
  title: 'Forecast · total spent by month (£)',
  theme: 'daylight',
  nodeId: 'forecast',
  axToken: 'AX_TOKEN',
  stateToken: 'STATE_TOKEN',
  spec: {
    root: 'forecast',
    elements: {
      forecast: {
        type: 'LineChart',
        props: {
          data: { $state: '/ax/forecast' },
          xKey: 'month',
          yKey: 'spent',
          color: '#137768',
        },
        children: [],
      },
    },
  },
});
if (!graph.includes('"AX_TOKEN"') || !graph.includes('"STATE_TOKEN"')) throw new Error('Missing graph viewer');
// The viewer can mount off screen. Draw the whole line even if the browser
// suspends the chart's entrance animation until the visitor pans over to it.
// All six months fit even when a phone card is narrower than the usual 320px plot.
await Bun.write(
  'dist/pages/forecast.html',
  graph.replace(
    '</head>',
    `<style>
      .recharts-line-curve { stroke-dasharray: none !important }
      .pmx-chart--line { min-width: 0 }
      /* Keep the 220px plot's month labels above the landscape action bar. */
      @media (max-height: 240px) { .pmx-chart--line { padding-block: 0; zoom: .9 } }
    </style></head>`,
  ),
);
