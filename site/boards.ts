import { batch, computed, effect, signal, untracked } from '@preact/signals';
import { marked } from 'marked';
import { activeBoardId } from '../src/client/state/boards-store.js';
import {
  applyServerCanvasLayout,
  axSurfaceState,
  canvasTheme,
  contextPinnedNodeIds,
  nodes,
  replaceContextPinsFromServer,
  resetCanvasInteractionState,
} from '../src/client/state/canvas-store.js';
import { applyContextStatus, type NodeReadStatus, nodeReadStatus } from '../src/client/state/context-status-store.js';
import { resolveIframeMode } from '../src/client/state/iframe-mode.js';
import { installWorkbenchDownload, installWorkbenchTransport } from '../src/client/state/workbench-transport.js';
import type { CanvasEdge, CanvasNodeState } from '../src/client/types.js';
import { buildHtmlSurfaceDocument } from '../src/server/html-surface.js';
import { building, caption, draft, finishTurn, opening, playTurn, showCollaborators } from './playback.js';

declare const MODEL_SIZES: Record<string, number>;
declare const SURFACE_THEME: string;

export const areas = [
  { name: 'Cabin', x: 0, y: 0 },
  { name: 'Plan & 3D', x: 1700, y: 0 },
  { name: 'Materials', x: 1700, y: 830 },
  { name: 'Budget', x: 0, y: 830 },
  { name: 'Decisions', x: -1700, y: 830 },
  { name: 'Schedule', x: -1700, y: 0 },
];
export const areaLabels = areas.map(({ name, x, y }) => caption(name, x, y - 28, 56));
export const pounds = (amount: number) => `£${amount.toLocaleString('en-GB')}`;
export const cabin = computed(() => activeBoardId.value === 'cabin');
// Pins choose context. Only a sent prompt changes the work on the board.
export const scenario = signal<'estimate' | 'slope' | 'flat' | null>(null);
export const promptReady = computed(
  () => !scenario.value && contextPinnedNodeIds.value.has(cabin.value ? 'note' : 'budget'),
);
export const priced = computed(() => scenario.value === 'estimate' && draft.value !== 'budget');
export const keepPine = computed(() => scenario.value === 'slope' && draft.value !== 'pine');
const wood = signal<'Cedar' | 'Larch'>('Cedar');
const roof = signal<'Steel' | 'Zinc'>('Steel');

const initialPins = { meet: ['source', 'drawing'], cabin: ['plot', 'brief'] };
const boards = new Map<string, { pins: string[]; reads: NodeReadStatus[]; scenario: typeof scenario.value }>();

export function sendPrompt() {
  batch(() => {
    scenario.value = cabin.peek() ? 'slope' : 'estimate';
    playTurn(cabin.peek() ? 'pine' : 'budget');
  });
}

export function openBoard(name: keyof typeof initialPins, reset = false) {
  batch(() => {
    finishTurn();
    const current = activeBoardId.peek();
    if (current)
      boards.set(current, {
        pins: [...contextPinnedNodeIds.peek()],
        reads: [...nodeReadStatus.peek().values()],
        scenario: scenario.peek(),
      });
    const saved = reset ? undefined : boards.get(name);
    // Load the second sketch while Anna writes, only for visitors who open this board.
    if (name === 'cabin' && !saved) new Image().src = './pine.webp';
    resetCanvasInteractionState();
    activeBoardId.value = name;
    scenario.value = saved?.scenario ?? null;
    if (reset) {
      wood.value = 'Cedar';
      roof.value = 'Steel';
    }
    replaceContextPinsFromServer(saved?.pins ?? initialPins[name]);
    applyContextStatus({ nodes: saved?.reads });
    applyServerCanvasLayout(boardLayout());
    if (!saved) playTurn(name === 'meet' ? 'answer' : 'note');
  });
}

// One worksheet drives the calculator, materials list, download and running spend.
export const estimate = computed(() => {
  const site = keepPine.value ? 'Slope' : 'Flat';
  const lines: [month: string, item: string, quantity: string, cost: number][] = [
    ['Apr', `${site} foundations`, '1 site', keepPine.value ? 6000 : 2000],
    ['May', 'Timber frame', '60 m²', 12500],
    ['Jun', `${roof.value} roof`, '75 m²', roof.value === 'Steel' ? 6000 : 8500],
    ['Jun', 'Wood fibre insulation', '200 m²', 3500],
    ['Jul', 'Windows and doors', '1 set', 5500],
    ['Jul', `${wood.value} cladding`, '100 m²', wood.value === 'Cedar' ? 7000 : 4000],
    ['Aug', 'Pine floor and lining', '160 m²', 5500],
    ['Aug', 'Kitchen and bathroom', '1 set', 3000],
    ['Sep', 'Larch deck', '12 m²', 3000],
  ];
  let total = 0;
  const forecast = lines.flatMap(([month, , , amount], i) => {
    total += amount;
    return lines[i + 1]?.[0] === month ? [] : [{ month, spent: total }];
  });
  const csv = ['Month,Item,Quantity,Cost (GBP)', ...lines.map((row) => row.join(',')), `,Total,,${total}`].join('\r\n');
  const balance = `${pounds(Math.abs(50000 - total))} ${total > 50000 ? 'over' : 'under'} budget`;
  return { site, wood: wood.value, roof: roof.value, lines, total, balance, csv, forecast };
});

// These are authored HTML cards. The normal sandboxed viewer pushes updated
// figures into both tools without reloading the frame under the pointer.
const timber = `<div role="group" aria-label="Outside boards">
  <button data-choice="Cedar">Cedar <small>£7,000</small></button>
  <button data-choice="Larch">Larch <small>£4,000</small></button>
</div>`;
const tools = {
  estimate: `<div class="sum"><strong></strong><span></span></div><p></p>${timber}`,
  choices: `<h3>Outside boards · 100 m²</h3>${timber}
    <h3>Standing seam roof · 75 m²</h3>
    <div role="group" aria-label="Roof">
      <button data-choice="Steel">Steel <small>£6,000</small></button>
      <button data-choice="Zinc">Zinc <small>£8,500</small></button>
    </div>
    <div class="sum"><strong></strong><span></span></div><p></p>`,
};
const calculator = (body: string) => `
  <style>
    * { box-sizing: border-box; margin: 0; }
    body { display: grid; min-height: 100vh; align-content: space-evenly; max-width: 540px;
      margin: auto; gap: 6px; padding: 8px 14px; font: 15px/1.25 var(--font-ui); color: var(--c-text); }
    div { display: flex; gap: 8px; align-items: center; }
    strong { font-size: 26px; letter-spacing: -.04em; }
    h3 { font-size: 17px; font-weight: 600; }
    span { color: var(--c-ok); font-size: 13px; font-weight: 600; }
    .over { color: var(--c-warn); }
    .sum { justify-content: space-between; flex-wrap: wrap; }
    p { color: var(--c-text-soft); }
    button { flex: 1; cursor: pointer; font: inherit; font-weight: 600; color: inherit;
      background: var(--c-panel); padding: 8px 2px; border: 1px solid var(--c-line); border-radius: 7px; }
    button[aria-pressed=true] { color: var(--c-panel); background: var(--c-text); border-color: var(--c-text); }
    small { font-size: 13px; font-weight: 400; }
    @media (pointer: coarse) { button { min-height: 44px; } }
    @media (hover: hover) { button:hover { border-color: var(--c-text); } }
    @media (prefers-reduced-motion: no-preference) { button:active { transform: scale(.97); } }
  </style>
  ${body}
  <script>
    const choices = document.querySelectorAll('button');
    for (const button of choices) button.onclick = () => PMX_AX.emit('choose', { value: button.dataset.choice });
    function show() {
      const { site, wood, roof, balance, total } = PMX_AX.state;
      document.querySelector('strong').textContent = '£' + total.toLocaleString('en-GB');
      const status = document.querySelector('span');
      status.textContent = (total > 50000 ? '⚠ ' : '✓ ') + balance;
      status.classList.toggle('over', total > 50000);
      document.querySelector('p').textContent = site === 'Slope'
        ? 'Keeping the pine adds £4,000 for foundations.'
        : wood + (total <= 50000 ? ' fits' : ' won’t fit') + ' the budget on flat ground.';
      for (const button of choices) button.setAttribute('aria-pressed', [wood, roof].includes(button.dataset.choice));
    }
    show();
    window.addEventListener('pmx-ax-update', show);
  </script>`;

export function boardLayout() {
  const cards: CanvasNodeState[] = [];
  const edges: CanvasEdge[] = [];
  function card(
    area: number,
    id: string,
    title: string,
    [x, y, width, height]: [number, number, number, number],
    type: CanvasNodeState['type'],
    body: string | Record<string, unknown>,
  ) {
    cards.push({
      id,
      type,
      position: { x: areas[area].x + x, y: areas[area].y + y },
      size: { width, height },
      zIndex: cards.length + 1,
      pinned: false,
      collapsed: false,
      data: { title, strictSize: true, area, ...(typeof body === 'string' ? { content: body } : body) },
    });
  }
  function link(from: string, to: string, label: string, kind = 'informs') {
    edges.push({ id: `${from}-${to}`, from, to, label, type: 'relation', kind });
  }
  const image = (file: string, alt: string, caption: string) => ({
    src: new URL(`${file}.webp`, location.href).href,
    alt,
    caption,
  });
  const tool = (id: keyof typeof tools) => ({ html: calculator(tools[id]), axCapabilities: { enabled: true } });
  const plot = image('plot', 'The lakeshore slopes up to the right of an old pine.', 'The flat spot by the lake');
  const sketch = image(
    'cabin',
    'A honey-coloured timber cabin with a deck and a glass gable, where the pine stood.',
    'First idea · remove the pine',
  );

  if (!cabin.value) {
    // The name tags stay at screen size. Leave room between rows even at laptop fit.
    card(0, 'question', 'Your question · sent in chat', [0, 0, 422, 96], 'markdown', '## What is PMX Canvas?');
    card(0, 'answer', 'Your AI assistant', [0, 142, 422, 192], 'response', {
      status: draft.value === 'answer' ? 'streaming' : 'Example reply',
      content:
        'Connect your own AI assistant and edit the same canvas in real time. Your files and my answers stay here, even in a new chat.' +
        (draft.value === 'answer'
          ? ''
          : '\n\n**Pin what I should use, then ask in chat.** I’ll put the answer beside the sources.'),
    });
    card(
      0,
      'budget',
      'Your budget',
      [0, 380, 422, 120],
      'markdown',
      'We have **£50,000** for the cabin, including the deck. Can we afford cedar?',
    );
    card(0, 'source', 'Your photo', [500, 0, 324, 268], 'image', plot);
    card(0, 'drawing', 'AI sketch', [900, 0, 324, 268], 'image', sketch);
    link('question', 'answer', '');
    if (!opening.value) link('source', 'drawing', 'site');
    if (priced.value) {
      const { lines, total, wood } = estimate.value;
      const ground = lines[0][3];
      const cladding = lines[5][3];
      card(
        0,
        'breakdown',
        'AI cost breakdown',
        [500, 316, 294, 184],
        'markdown',
        `Cabin and deck **${pounds(total - ground - cladding)}**\n\nFoundations **${pounds(ground)}**\n\n${wood} boards **${pounds(cladding)}**`,
      );
      card(0, 'quick-cost', 'AI estimate · try another timber', [870, 316, 354, 184], 'html', tool('estimate'));
      link('drawing', 'quick-cost', 'cost', 'derived');
      link('budget', 'breakdown', 'limit', 'supports');
      link('breakdown', 'quick-cost', 'total', 'derived');
    } else {
      card(
        0,
        'today',
        'Today · a new chat',
        [500, 316, 724, 184],
        'markdown',
        `## What would this cost?\n\nYesterday your assistant sketched a cabin from your photo. ${draft.value === 'budget' ? '**Your assistant is reading the cards…**' : promptReady.value ? '**Your budget is pinned.** Send the question in your assistant’s chat.' : '**Pin your budget**, then ask for an estimate in a new chat. No need to explain the project again.'}`,
      );
      if (!opening.value) link('drawing', 'today', 'idea');
      link('budget', opening.value ? 'story' : 'today', 'limit', 'supports');
    }
    // Keep the real cards mounted behind the illustration so their pins survive the reveal.
    if (opening.value) {
      card(
        0,
        'story',
        'Yesterday’s cabin idea',
        [500, 0, 724, 500],
        'image',
        image(
          'story',
          'A hand pins a photo of the lake beside a pencil sketch of a timber cabin.',
          'You added a photo of the plot. Your assistant sketched a cabin for four.',
        ),
      );
    }
    return { nodes: cards, edges };
  }

  const { lines, wood, roof, csv, total, balance } = estimate.value;
  const pine = keepPine.value;
  const compared = pine || scenario.value === 'flat';
  card(0, 'plot', 'Our plot', [0, 0, 326, 272], 'image', plot);
  card(
    0,
    'brief',
    'Our wish list',
    [0, 316, 326, 184],
    'markdown',
    '## Where should we build our cabin?\n\nRoom for four, a deck facing the lake and a budget of **£50,000**.',
  );
  card(0, 'first', 'AI sketch · on flat ground', [412, 0, 376, 316], 'image', sketch);
  card(
    0,
    'note',
    'Anna’s note',
    [412, 360, 376, 140],
    'markdown',
    draft.value === 'note' ? '“Can we **keep the old pine**?”' : '“Can we **keep the old pine**? Grandpa planted it.”',
  );
  if (compared) {
    card(
      0,
      'reply',
      'Your AI · keep the pine',
      [874, 0, 350, 272],
      'image',
      image(
        'pine',
        'The new sketch moves the cabin up the slope, keeping the pine on the left.',
        'I moved the cabin uphill.',
      ),
    );
    link('note', 'reply', 'keep', 'supports');
  } else {
    card(0, 'reply', 'AI assistant', [874, 0, 350, 249], 'response', {
      status: 'Example reply',
      content:
        '## Build on the flat spot\n\nI used your photo and wish list. The deck faces the lake, and the ground needs less work.\n\n**We’d have to cut down the pine.**',
    });
  }
  card(0, 'estimate', 'Try a different timber', [874, 316, 350, 184], 'html', tool('estimate'));
  link('plot', 'first', 'site');
  link('brief', 'first', 'asks', 'supports');
  link('first', 'reply', compared ? 'revise' : 'why');
  link(scenario.value === 'flat' ? 'first' : 'reply', 'estimate', 'cost', 'supports');

  const model = `${wood}-${roof}.glb`.toLowerCase();
  card(
    1,
    'plan',
    'Floor plan · 10 × 6 m',
    [0, 0, 548, 386],
    'image',
    image(
      'plan',
      'A drawing of the deck, living room and kitchen on the left. A bathroom, twin and double bedrooms sit on the right.',
      'Deck faces the lake · 60 m² inside',
    ),
  );
  card(1, 'model', model, [648, 0, 576, 386], 'file', {
    attachmentId: model,
    mime: 'model/gltf-binary',
    size: MODEL_SIZES[model],
  });
  card(
    1,
    'rooms',
    'Can four people stay?',
    [0, 402, 548, 98],
    'markdown',
    'One double room and two single beds. No sofa bed needed.',
  );
  card(
    1,
    'finish',
    'Exterior study',
    [648, 402, 576, 98],
    'markdown',
    `**${wood} boards · ${roof.toLowerCase()} roof.** Change both in Materials to compare.`,
  );
  link('plan', 'model', 'build', 'derived');
  link('rooms', 'finish', 'check');

  card(
    2,
    'wood',
    'Timber samples',
    [0, 0, 332, 284],
    'image',
    image('timber', 'Reddish cedar beside paler local larch.', 'Cedar at left · larch at right'),
  );
  card(
    2,
    'tradeoff',
    'What changes?',
    [0, 314, 332, 186],
    'markdown',
    '**Larch saves £3,000.** Both woods turn silver if left untreated.\n\nA pale zinc roof adds **£2,500** over dark steel.',
  );
  card(2, 'choices', 'Compare the finishes', [406, 0, 360, 500], 'html', tool('choices'));
  const materials = lines.filter((_, i) => i !== 0 && i !== 7);
  card(
    2,
    'materials',
    'Materials · sample allowances',
    [844, 0, 380, 500],
    'markdown',
    `| Material | Qty | Cost |\n| --- | ---: | ---: |\n${materials.map(([, name, qty, price]) => `| ${name} | ${qty} | ${pounds(price)} |`).join('\n')}\n\n**Interior:** oiled pine flooring and clear-finished lining. Ask for offcuts to test the finish in daylight.`,
  );
  link('wood', 'choices', 'pick');
  link('tradeoff', 'choices', 'cost', 'supports');
  link('choices', 'materials', 'list', 'derived');

  card(3, 'csv', 'cabin-budget.csv', [0, 0, 544, 500], 'file', { path: 'cabin-budget.csv', fileContent: csv });
  card(3, 'forecast', 'Forecast · total spent by month (£)', [638, 0, 586, 324], 'graph', {
    url: '/api/canvas/json-render/view?nodeId=forecast',
    graphType: 'line',
    specVersion: 1,
    trustedDomain: true,
    sourceServer: 'pmx-canvas',
  });
  card(
    3,
    'cost',
    'Where we land',
    [638, 346, 586, 154],
    'markdown',
    `## ${pounds(total)} · ${balance}\n\n${pine ? 'Sloped' : 'Flat'} site, ${wood.toLowerCase()} walls and a ${roof.toLowerCase()} roof. Sample costs only. Land, permits and contingency are extra.`,
  );
  link('csv', 'forecast', 'add up', 'derived');
  link('csv', 'cost', 'total', 'supports');

  const flat = total - (pine ? 4000 : 0);
  card(
    4,
    'tree',
    'Decision tree',
    [0, 155, 296, 190],
    'markdown',
    `## Keep the old pine?\n\n${pine ? 'The second sketch keeps it. Follow **Yes**.' : 'The first sketch takes it out. Follow **No** for the cheaper site.'}`,
  );
  card(
    4,
    'slope',
    'Move uphill',
    [410, 0, 332, 216],
    'markdown',
    `## ${pounds(flat + 4000)} on the slope\n\nRoom for the pine. The deeper foundations add £4,000.\n\n**Still within £50,000?**`,
  );
  card(
    4,
    'flat',
    'Build on the flat',
    [410, 308, 332, 192],
    'markdown',
    `## ${pounds(flat)} by the water\n\nLose the pine. Check if it’s protected before considering this option.`,
  );
  card(
    4,
    'survey',
    'Check the site',
    [864, 0, 360, 135],
    'markdown',
    'Mark out the deck and ask a tree specialist how far to stay from the roots.',
  );
  card(
    4,
    'save',
    'Change the materials',
    [864, 196, 360, 140],
    'markdown',
    '**Larch + steel = £49,000** on the slope. Keep the tree with £1,000 to spare.',
  );
  card(
    4,
    'choice',
    'Our current choice',
    [864, 376, 360, 124],
    'markdown',
    `**${pine ? 'Keep the pine' : 'Remove the pine'} · ${wood} + ${roof.toLowerCase()}**\n\n${pounds(total)} · ${balance}.`,
  );
  link('tree', 'slope', 'Yes', 'supports');
  link('tree', 'flat', 'No');
  link('slope', 'survey', 'Yes', 'supports');
  link('slope', 'save', 'No');

  card(
    5,
    'schedule',
    'Build schedule · April to September',
    [0, 0, 712, 292],
    'mermaid',
    `---
config:
  gantt:
    useWidth: 680
    fontSize: 14
    leftPadding: 32
    rightPadding: 32
---
gantt
    dateFormat YYYY-MM-DD
    axisFormat %b
    tickInterval 1month
    todayMarker off
    Foundations :2027-04-01, 2027-05-01
    Frame :2027-05-01, 2027-06-01
    Roof :2027-06-01, 2027-07-01
    Cladding :2027-07-01, 2027-08-01
    Interior :2027-08-01, 2027-09-01
    Deck :2027-09-01, 2027-09-30`,
  );
  card(
    5,
    'quotes',
    `Builder’s quote · ${wood.toLowerCase()} and ${roof.toLowerCase()}`,
    [0, 312, 712, 188],
    'markdown',
    `| Site | Old pine | Foundations | Total |
| --- | --- | ---: | ---: |
| ${pine ? 'Flat' : '**Flat**'} | Remove | £2,000 | ${pounds(flat)} |
| ${pine ? '**Slope**' : 'Slope'} | Keep | £6,000 | ${pounds(flat + 4000)} |`,
  );
  card(5, 'design', 'Compare the two sites', [814, 0, 410, 130], 'status', {
    workState: compared ? 'done' : 'todo',
    detail: pine
      ? 'Both designs face the lake. We chose the slope to keep the pine.'
      : scenario.value === 'flat'
        ? 'We chose the flat site to save £4,000 on foundations.'
        : 'Pin Anna’s note and ask for a design that keeps the pine.',
  });
  card(5, 'order', 'Get written quotes', [814, 170, 410, 164], 'status', {
    workState: 'in-progress',
    progress: 50,
    detail: `One of two quotes in. Confirm the price of ${wood.toLowerCase()} and ${roof.toLowerCase()} before ordering.`,
  });
  card(5, 'permit', 'Before breaking ground', [814, 374, 410, 126], 'status', {
    workState: 'todo',
    detail: pine
      ? 'Confirm the distance to the roots before marking out the foundations.'
      : 'Check tree protection rules before clearing the site.',
  });
  link('schedule', 'design', 'start');
  link('quotes', 'order', 'check', 'supports');
  link('design', 'order', '');
  link('order', 'permit', '');
  link('permit', 'survey', 'visit');
  link('estimate', 'csv', 'items', 'derived');
  link('model', 'choices', 'finish');
  link('forecast', 'tradeoff', 'compare');
  link('choice', 'csv', 'budget');
  return { nodes: cards, edges };
}

// GitHub Pages has no Canvas server. Only the example data and prepared replies
// are local; the viewport, viewers, controls and bridge are the workbench's.
export function startDemo() {
  canvasTheme.value = 'daylight';
  openBoard(location.hash === '#cabin' ? 'cabin' : 'meet');
  installWorkbenchTransport(async (input, init) => {
    const { pathname, searchParams } = new URL(String(input), location.href);
    if (pathname === '/api/render') {
      const { markdown } = JSON.parse(String(init?.body));
      return Response.json({ html: marked.parse(markdown, { async: false }) });
    }
    if (pathname === '/api/canvas/ax/interaction') {
      const { value } = JSON.parse(String(init?.body)).payload;
      // Input inside the calculator iframe doesn't reach the board's capture handlers.
      batch(() => {
        finishTurn();
        if (value === 'Cedar' || value === 'Larch') wood.value = value;
        if (value === 'Steel' || value === 'Zinc') roof.value = value;
      });
      return Response.json({ ok: true });
    }
    const model = pathname.match(/^\/api\/canvas\/attachments\/((?:cedar|larch)-(?:zinc|steel)\.glb)\/bytes$/);
    if (model) return fetch(`./${model[1]}`, init);
    if (pathname === '/api/canvas/json-render/view') {
      const frame = await fetch('./forecast.html', init);
      if (!frame.ok) return frame;
      return new Response(
        (await frame.text())
          .replace('"AX_TOKEN"', JSON.stringify(searchParams.get('axToken')))
          .replace('"STATE_TOKEN"', JSON.stringify(searchParams.get('stateToken'))),
      );
    }
    if (pathname.startsWith('/api/canvas/surface/')) {
      const card = nodes.peek().get(pathname.split('/').at(-1)!)!;
      return new Response(
        buildHtmlSurfaceDocument(String(card.data.html), {
          title: String(card.data.title),
          theme: 'daylight',
          nodeId: card.id,
          inlineThemeCss: SURFACE_THEME,
          themeToken: searchParams.get('themeToken')!,
          axBridge: true,
          axToken: searchParams.get('axToken')!,
          axState: estimate.peek(),
        }),
      );
    }
    if (pathname === '/api/canvas/imports') return Response.json({ imports: [] });
    if (pathname === '/api/workbench/poll') return Response.json({ events: [] });
    if (['/api/canvas/context-pins', '/api/canvas/viewport', '/api/canvas/update'].includes(pathname)) {
      return Response.json({ ok: true });
    }
    return new Response(null, { status: 404 });
  });
  installWorkbenchDownload(async (file) => {
    const link = document.createElement('a');
    link.download = file.name;
    link.href = `data:${file.mimeType}${'blob' in file ? `;base64,${file.blob}` : `,${encodeURIComponent(file.text)}`}`;
    link.click();
    return {};
  });
  void resolveIframeMode();
  effect(() => {
    const layout = boardLayout();
    const step = building.value;
    // Reconcile the real cards as they arrive. The workbench only shows links
    // whose endpoints exist. Anna adds her note once the plan is on the board.
    if (step) {
      const last = layout.nodes.findIndex((card) => card.id === step.through);
      layout.nodes = layout.nodes.slice(0, last + 1).filter((card) => card.id !== 'note');
    }
    const labels =
      step?.wide && step.through !== 'estimate'
        ? areaLabels.filter((_, i) => layout.nodes.some((card) => card.data.area === i))
        : [];
    if (step && !step.wide && ['first', 'reply', 'estimate'].includes(step.through)) {
      labels.push(caption('I used both pins for this sketch', 14, 300, 17));
    }
    untracked(() => {
      // A new reply or price must not undo the visitor's arrangement.
      for (const card of layout.nodes) {
        const current = nodes.peek().get(card.id);
        if (current) {
          card.position = current.position;
          card.zIndex = current.zIndex;
        }
      }
      applyServerCanvasLayout({ ...layout, annotations: labels });
    });
  });
  effect(() => {
    const revised = priced.value || keepPine.value;
    const hint = revised ? wood.value === 'Cedar' : !scenario.value && !promptReady.value;
    showCollaborators(cabin.value, revised, hint);
  });
  effect(() => {
    axSurfaceState.value = estimate.value;
  });
  effect(() => {
    // Re-pinning a source needs a new read, even if the previous answer is still visible.
    const ids = contextPinnedNodeIds.value;
    const reads = [...nodeReadStatus.peek().values()];
    applyContextStatus({ nodes: reads.filter((read) => ids.has(read.nodeId)) });
  });
}
