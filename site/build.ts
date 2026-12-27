import { basename } from 'node:path';
import { buildJsonRenderViewerHtml } from '../src/json-render/server.js';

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
