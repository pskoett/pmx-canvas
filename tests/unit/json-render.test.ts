import { describe, expect, test } from 'bun:test';
import demo from '../../src/server/demo-state.json';
import {
  applyJsonRenderStreamPatches,
  buildGraphSpec,
  buildJsonRenderViewerHtml,
  emptyStreamingSpec,
  normalizeAndValidateJsonRenderSpec,
  normalizeGraphType,
  readJsonRenderBundle,
} from '../../src/json-render/server.ts';

test('viewer fonts are self-contained for srcdoc and offline exports', async () => {
  const { css } = await readJsonRenderBundle();
  const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((match) => match[1]!);
  expect(faces.some((face) => face.includes('font-family: "IBM Plex Sans"'))).toBe(true);
  expect(faces.some((face) => face.includes('font-family: "IBM Plex Mono"'))).toBe(true);
  for (const face of faces) expect(face).toMatch(/src:\s*url\("data:font\/woff2;base64,[A-Za-z0-9+/=]+"\)/);
});

test('viewer runtime nonce is sanitized and independent of AX enablement', async () => {
  const html = await buildJsonRenderViewerHtml({
    title: 'State handoff',
    nodeId: 'json-node',
    stateToken: 'ui-123</script>',
    spec: { root: 'text', elements: { text: { type: 'Text', props: { text: 'Hello' }, children: [] } } },
  });
  expect(html.match(/window\.__PMX_CANVAS_UI_STATE_TOKEN__ = ([^;]+);/)?.[1]).toBe('"ui-123script"');
  expect(html.match(/window\.__PMX_CANVAS_JSON_RENDER_NODE_ID__ = ([^;]+);/)?.[1]).toBe('"json-node"');
  expect(html.includes('window.__PMX_CANVAS_AX_TOKEN__ =')).toBe(false);
});

describe('json-render validation', () => {
  test('Table keeps later cells aligned across missing values', () => {
    const table = normalizeAndValidateJsonRenderSpec({
      type: 'Table',
      props: { columns: ['A', null, 'C'], rows: [[0, null, false]] },
    });
    expect(table.elements.root).toMatchObject({ props: { columns: ['A', '', 'C'], rows: [['0', '', 'false']] } });
  });

  test('revalidates every saved demo card and graph', () => {
    const surfaces = demo.nodes.filter((node) => node.type === 'json-render' || node.type === 'graph');
    expect(surfaces).toHaveLength(15);
    for (const { data } of surfaces) {
      expect(normalizeAndValidateJsonRenderSpec(data.spec)).toMatchObject({ root: data.spec?.root });
    }
  });

  test('a directive does not excuse an invalid sibling or missing required prop', () => {
    expect(() =>
      normalizeAndValidateJsonRenderSpec({
        type: 'Card',
        props: { title: { $state: '/title' }, centered: 'yes' },
      }),
    ).toThrow('elements.root.props.centered');
    expect(() => normalizeAndValidateJsonRenderSpec({ type: 'Heading', props: {} })).toThrow(
      'elements.root.props.text',
    );
  });

  test('preserves state and element repeat, watch, slots and chained-action parameters', () => {
    const state = { teams: [{ id: 'alpha', tasks: [{ title: 'Ship' }] }], status: 'draft' };
    const repeat = { statePath: { $item: 'tasks' }, key: 'title' };
    const watch = { '/status': { action: 'setState', params: { statePath: '/changed', value: true } } };
    const slots = { header: ['label'] };
    const on = {
      press: {
        action: 'validateForm',
        onSuccess: { action: 'setState', params: { statePath: '/status', value: 'done' } },
      },
    };
    const spec = normalizeAndValidateJsonRenderSpec({
      root: 'card',
      state,
      elements: {
        card: { type: 'Card', props: {}, repeat, watch, slots, on },
        label: { type: 'Text', props: { text: 'Heading' } },
      },
    });
    expect(spec.state).toEqual(state);
    expect(spec.elements.card).toMatchObject({ repeat, watch, slots, on });
  });

  test('rejects specs without root and elements', () => {
    expect(() => normalizeAndValidateJsonRenderSpec({})).toThrow('Missing root and elements in spec.');
  });

  test('validates a spec whose elements have no `on` bindings (on is optional)', () => {
    // Most elements have no event bindings. The schema requires `on`, so
    // normalization must default it — a spec that omits `on` must still validate.
    const spec = normalizeAndValidateJsonRenderSpec({
      root: 'card',
      elements: {
        card: { type: 'Card', props: { title: 'No actions' }, children: ['t'] },
        t: { type: 'Text', props: { text: 'plain' }, children: [] },
      },
    });
    expect((spec.elements.card as { on: Record<string, unknown> }).on).toEqual({});
    expect((spec.elements.t as { on: Record<string, unknown> }).on).toEqual({});
  });

  test('preserves an authored `on` binding through validation', () => {
    const spec = normalizeAndValidateJsonRenderSpec({
      root: 'card',
      elements: {
        card: {
          type: 'Card',
          props: { title: 'Actionable' },
          on: { press: { action: 'ax.work.create', params: { title: 'X' } } },
          children: [],
        },
      },
    });
    expect((spec.elements.card as { on: Record<string, unknown> }).on.press).toBeDefined();
  });

  test('rejects an unknown $-keyed directive instead of rendering "[object Object]"', () => {
    expect(() =>
      normalizeAndValidateJsonRenderSpec({
        root: 'h',
        elements: {
          h: { type: 'Heading', props: { text: { $path: '/title' } }, children: [] },
        },
      }),
    ).toThrow(/Unknown directive "\$path"/);
    expect(() =>
      normalizeAndValidateJsonRenderSpec({
        root: 'h',
        elements: {
          h: { type: 'Heading', props: { text: { $path: '/title' } }, children: [] },
        },
      }),
    ).toThrow(/"\$state"/);
  });

  test('still accepts recognized directives and $state bindings', () => {
    const spec = normalizeAndValidateJsonRenderSpec({
      root: 'card',
      elements: {
        card: {
          type: 'Card',
          props: {
            title: { $state: '/title' },
            description: { $format: 'currency', value: 5 },
          },
          children: [],
        },
      },
    });
    expect((spec.elements.card as { props: Record<string, unknown> }).props.title).toEqual({ $state: '/title' });
    expect((spec.elements.card as { props: Record<string, unknown> }).props.description).toEqual({
      $format: 'currency',
      value: 5,
    });
  });

  test.each(['Radio', 'Select'])('rejects %s option values that its labels would replace', (type) => {
    const normalize = (props: Record<string, unknown>) =>
      normalizeAndValidateJsonRenderSpec({
        root: 'wood',
        elements: { wood: { type, props: { label: 'Boards', ...props }, children: [] } },
      }).elements.wood as { props: { options: string[] } };
    const priced = [
      { label: 'Cedar', value: '7000' },
      { label: 'Larch', value: '4000' },
    ];

    expect(() => normalize({ options: priced })).toThrow(
      /elements\.wood\.props\.options: .*"Cedar" \("7000"\).*"options": \["Cedar","Larch"\].*ToggleGroup with "items": \[\{"label":"Cedar","value":"7000"\}/,
    );
    expect(() => normalize({ items: priced })).toThrow(/elements\.wood\.props\.items/);
    expect(() => normalize({ options: [{ label: 'Cedar', value: 7000 }] })).toThrow(/"Cedar" \("7000"\)/);
    expect(() => normalize({ options: [{ label: 'None', value: '' }] })).toThrow(/"None" \(""\)/);

    expect(
      normalize({
        options: ['Cedar', { label: 'Larch', value: 'Larch' }, { label: 'Pine' }, { value: 'Oak' }, { value: 30 }, 40],
      }).props.options,
    ).toEqual(['Cedar', 'Larch', 'Pine', 'Oak', '30', '40']);
  });

  test.each([
    ['ToggleGroup', 'items', 'value'],
    ['ButtonGroup', 'buttons', 'selected'],
  ])('keeps number values in %s choices as text', (type, choices, selected) => {
    const priced = [
      { label: 'Cedar', value: 7000 },
      { label: 'Free', value: 0 },
    ];
    const text = [
      { label: 'Cedar', value: '7000' },
      { label: 'Free', value: '0' },
    ];
    const input = {
      root: 'wood',
      state: { wood: 7000, other: 5 },
      elements: { wood: { type, props: { [choices]: priced, [selected]: { $bindState: '/wood' } }, children: [] } },
    };
    const bound = normalizeAndValidateJsonRenderSpec(input);
    expect(bound.elements.wood).toMatchObject({ props: { [choices]: text } });
    expect(bound.state).toEqual({ wood: '7000', other: 5 });
    expect(input.state.wood).toBe(7000);
    expect(normalizeAndValidateJsonRenderSpec(bound)).toEqual(bound);

    const literal = normalizeAndValidateJsonRenderSpec({ type, props: { options: priced, [selected]: 0 } });
    expect(literal.elements.root).toMatchObject({ props: { [choices]: text } });
    expect(literal.state).toEqual({ form: { root: '0' } });

    // Authored text choices leave a number shared with another control alone.
    const shared = normalizeAndValidateJsonRenderSpec({
      ...input,
      elements: { wood: { type, props: { [choices]: text, [selected]: { $bindState: '/wood' } }, children: [] } },
    });
    expect(shared.state?.wood).toBe(7000);
  });

  test('accepts minimal valid specs', () => {
    const spec = normalizeAndValidateJsonRenderSpec({
      root: 'card',
      elements: {
        card: {
          type: 'Card',
          props: {
            title: 'Test card',
          },
          children: [],
        },
      },
    });

    expect(spec.root).toBe('card');
    expect(Object.keys(spec.elements)).toEqual(['card']);
    expect((spec.elements.card as { visible?: boolean }).visible).toBe(true);
  });

  test('normalizes common element aliases and cleans non-string children', () => {
    const spec = normalizeAndValidateJsonRenderSpec({
      root: 'panel',
      elements: {
        panel: {
          type: 'Panel',
          props: {
            title: 'Alias card',
            description: null,
            maxWidth: 'full',
            centered: false,
          },
          children: ['copy', 123, null],
        },
        copy: {
          type: 'Text',
          props: {
            text: 'Hello',
          },
          children: [],
        },
      },
    });

    expect((spec.elements.panel as { type: string }).type).toBe('Card');
    expect((spec.elements.panel as { children: unknown[] }).children).toEqual(['copy']);
    expect((spec.elements.panel as { props: Record<string, unknown> }).props.description).toBeUndefined();
  });

  test('normalizes legacy Badge label and status variants', () => {
    const spec = normalizeAndValidateJsonRenderSpec({
      root: 'card',
      elements: {
        card: {
          type: 'Card',
          props: {
            title: 'Legacy badge',
          },
          children: ['healthy', 'info', 'warning', 'error', 'danger'],
        },
        healthy: {
          type: 'Badge',
          props: {
            label: 'Healthy',
            variant: 'success',
          },
        },
        info: {
          type: 'Badge',
          props: {
            label: 'Heads up',
            variant: 'info',
          },
        },
        warning: {
          type: 'Badge',
          props: {
            label: 'Attention',
            variant: 'warning',
          },
        },
        error: {
          type: 'Badge',
          props: {
            label: 'Build broken',
            variant: 'error',
          },
        },
        danger: {
          type: 'Badge',
          props: {
            text: 'Blocked',
            variant: 'danger',
          },
        },
      },
    });

    expect((spec.elements.healthy as { props: Record<string, unknown> }).props).toEqual(
      expect.objectContaining({
        text: 'Healthy',
        variant: 'success',
      }),
    );
    expect((spec.elements.info as { props: Record<string, unknown> }).props).toEqual(
      expect.objectContaining({
        text: 'Heads up',
        variant: 'info',
      }),
    );
    expect((spec.elements.warning as { props: Record<string, unknown> }).props).toEqual(
      expect.objectContaining({
        text: 'Attention',
        variant: 'warning',
      }),
    );
    expect((spec.elements.error as { props: Record<string, unknown> }).props).toEqual(
      expect.objectContaining({
        text: 'Build broken',
        variant: 'error',
      }),
    );
    expect((spec.elements.danger as { props: Record<string, unknown> }).props).toEqual(
      expect.objectContaining({
        text: 'Blocked',
        variant: 'danger',
      }),
    );

    // After normalization the legacy `label` key must be gone — the spec
    // should carry exactly one of `text` or `label`, never both.
    for (const key of ['healthy', 'info', 'warning', 'error', 'danger'] as const) {
      const props = (spec.elements[key] as { props: Record<string, unknown> }).props;
      expect('label' in props).toBe(false);
    }
  });

  test('wraps bare component specs for legacy callers', () => {
    const normalized = normalizeAndValidateJsonRenderSpec({
      type: 'Badge',
      props: { label: 'Legacy Badge', variant: 'success' },
    });

    expect(normalized.root).toBe('root');
    expect(normalized.elements.root).toEqual(
      expect.objectContaining({
        type: 'Badge',
        props: expect.objectContaining({
          text: 'Legacy Badge',
          variant: 'success',
        }),
        visible: true,
        children: [],
      }),
    );
    expect((normalized.elements.root as { props?: Record<string, unknown> }).props).not.toHaveProperty('label');
  });
});

describe('graph builder', () => {
  test('resolves aliases for the new chart types', () => {
    expect(normalizeGraphType('area')).toBe('AreaChart');
    expect(normalizeGraphType('Scatter Plot')).toBe('ScatterChart');
    expect(normalizeGraphType('radar')).toBe('RadarChart');
    expect(normalizeGraphType('stacked-bar')).toBe('StackedBarChart');
    expect(normalizeGraphType('combo')).toBe('ComposedChart');
  });

  test('builds a radar spec inferring metrics from data', () => {
    const spec = buildGraphSpec({
      graphType: 'radar',
      data: [
        { axis: 'Speed', a: 10, b: 20 },
        { axis: 'Power', a: 30, b: 40 },
      ],
    });

    const chart = spec.elements.chart as { type: string; props: Record<string, unknown> };
    expect(chart.type).toBe('RadarChart');
    expect(chart.props.axisKey).toBe('axis');
    expect(chart.props.metrics).toEqual(['a', 'b']);
    expect(chart.props.showLegend).toBe(true);
  });

  test('builds compact graph specs that can hide legends and pie labels', () => {
    const pie = buildGraphSpec({
      graphType: 'pie',
      data: [{ name: 'A', value: 25 }],
      showLegend: false,
      showLabels: false,
    });
    const pieChart = pie.elements.chart as { props: Record<string, unknown> };
    expect(pieChart.props.showLegend).toBe(false);
    expect(pieChart.props.showLabels).toBe(false);

    const stacked = buildGraphSpec({
      graphType: 'stacked-bar',
      xKey: 'quarter',
      data: [{ quarter: 'Q1', north: 1, south: 2 }],
      showLegend: false,
    });
    const stackedChart = stacked.elements.chart as { props: Record<string, unknown> };
    expect(stackedChart.props.showLegend).toBe(false);
  });

  test('omits graph chart height unless explicitly provided', () => {
    const autoSized = buildGraphSpec({
      graphType: 'pie',
      data: [{ name: 'A', value: 25 }],
    });
    const autoSizedChart = autoSized.elements.chart as { props: Record<string, unknown> };
    expect(autoSizedChart.props).not.toHaveProperty('height');

    const fixedHeight = buildGraphSpec({
      graphType: 'pie',
      data: [{ name: 'A', value: 25 }],
      height: 280,
    });
    const fixedHeightChart = fixedHeight.elements.chart as { props: Record<string, unknown> };
    expect(fixedHeightChart.props.height).toBe(280);
  });

  test('builds a stacked-bar spec inferring series from data', () => {
    const spec = buildGraphSpec({
      graphType: 'stacked-bar',
      xKey: 'quarter',
      data: [
        { quarter: 'Q1', north: 1, south: 2 },
        { quarter: 'Q2', north: 3, south: 4 },
      ],
    });

    const chart = spec.elements.chart as { type: string; props: Record<string, unknown> };
    expect(chart.type).toBe('StackedBarChart');
    expect(chart.props.series).toEqual(['north', 'south']);
  });

  test('builds a composed spec with bar + line keys', () => {
    const spec = buildGraphSpec({
      graphType: 'composed',
      xKey: 'day',
      barKey: 'visits',
      lineKey: 'conversion',
      data: [{ day: 'Mon', visits: 100, conversion: 4.5 }],
    });

    const chart = spec.elements.chart as { type: string; props: Record<string, unknown> };
    expect(chart.type).toBe('ComposedChart');
    expect(chart.props.barKey).toBe('visits');
    expect(chart.props.lineKey).toBe('conversion');
  });

  test('scatter spec includes optional zKey', () => {
    const spec = buildGraphSpec({
      graphType: 'scatter',
      xKey: 'size',
      yKey: 'latency',
      zKey: 'weight',
      data: [{ size: 1, latency: 2, weight: 3 }],
    });

    const chart = spec.elements.chart as { type: string; props: Record<string, unknown> };
    expect(chart.type).toBe('ScatterChart');
    expect(chart.props.zKey).toBe('weight');
  });
});

describe('Tufte chart types', () => {
  test('resolves Tufte aliases', () => {
    expect(normalizeGraphType('spark')).toBe('Sparkline');
    expect(normalizeGraphType('sparkline')).toBe('Sparkline');
    expect(normalizeGraphType('slope')).toBe('Slopegraph');
    expect(normalizeGraphType('slopegraph')).toBe('Slopegraph');
  });

  test('builds a Sparkline spec', () => {
    const spec = buildGraphSpec({
      graphType: 'sparkline',
      xKey: 't',
      yKey: 'v',
      data: [
        { t: 1, v: 10 },
        { t: 2, v: 14 },
        { t: 3, v: 9 },
      ],
    });
    const chart = spec.elements.chart as { type: string; props: Record<string, unknown> };
    expect(chart.type).toBe('Sparkline');
  });

  test('builds a Slopegraph spec', () => {
    const spec = buildGraphSpec({
      graphType: 'slopegraph',
      data: [
        { label: 'A', before: 30, after: 48 },
        { label: 'B', before: 42, after: 40 },
      ],
    });
    const chart = spec.elements.chart as { type: string; props: Record<string, unknown> };
    expect(chart.type).toBe('Slopegraph');
  });

  test('BulletChart accepts the conventional "actual" measure key', () => {
    // Explicit "value" column still resolves to value.
    const withValue = buildGraphSpec({
      graphType: 'bullet',
      labelKey: 'label',
      targetKey: 'target',
      data: [{ label: 'Revenue', value: 275, target: 250 }],
    });
    expect((withValue.elements.chart as { props: Record<string, unknown> }).props.valueKey).toBe('value');

    // Data using "actual" (no explicit valueKey) now resolves to actual instead
    // of failing the data-key-mismatch check on a default of "value".
    const withActual = buildGraphSpec({
      graphType: 'bullet',
      labelKey: 'label',
      targetKey: 'target',
      data: [{ label: 'Revenue', actual: 275, target: 250 }],
    });
    const chart = withActual.elements.chart as { type: string; props: Record<string, unknown> };
    expect(chart.type).toBe('BulletChart');
    expect(chart.props.valueKey).toBe('actual');
  });
});

describe('json-render SpecStream', () => {
  test('applies add patches and accumulates the spec', () => {
    const spec = emptyStreamingSpec();
    const r1 = applyJsonRenderStreamPatches(spec, [
      { op: 'add', path: '/root', value: 'card' },
      { op: 'add', path: '/elements/card', value: { type: 'Card', props: { title: 'Live' }, children: [] } },
    ]);
    expect(r1.applied).toBe(2);
    expect(r1.skipped).toBe(0);
    expect((r1.spec as { root: string }).root).toBe('card');
    expect(Object.keys((r1.spec as { elements: Record<string, unknown> }).elements)).toContain('card');
  });

  test('skips malformed items without throwing', () => {
    const r = applyJsonRenderStreamPatches(emptyStreamingSpec(), ['not json', 42, { nope: true }]);
    expect(r.applied).toBe(0);
    expect(r.skipped).toBe(3);
  });

  test('rejects unsafe move/copy sources without changing the prototype', () => {
    const descriptor = Object.getOwnPropertyDescriptor(Object.prototype, 'toString')!;
    try {
      const result = applyJsonRenderStreamPatches(emptyStreamingSpec(), [
        { op: 'move', from: '/__proto__/toString', path: '/x' },
        JSON.stringify({ op: 'copy', from: '/constructor/prototype/toString', path: '/y' }),
        { op: 'move', path: '/z' },
      ]);
      expect(Object.getOwnPropertyDescriptor(Object.prototype, 'toString')).toEqual(descriptor);
      expect(result).toMatchObject({ applied: 0, skipped: 3 });
      expect(result.spec).toEqual(emptyStreamingSpec());
    } finally {
      Object.defineProperty(Object.prototype, 'toString', descriptor);
    }
  });

  test('still applies safe move and copy sources from object and JSONL patches', () => {
    const result = applyJsonRenderStreamPatches(emptyStreamingSpec(), [
      { op: 'add', path: '/state', value: { original: 'kept', moving: 17 } },
      { op: 'copy', from: '/state/original', path: '/state/copied' },
      JSON.stringify({ op: 'move', from: '/state/moving', path: '/state/moved' }),
    ]);
    expect(result).toMatchObject({ applied: 3, skipped: 0 });
    expect(result.spec.state).toEqual({ original: 'kept', copied: 'kept', moved: 17 });
  });

  test('rejects prototype-pollution paths and does not pollute Object.prototype', () => {
    const before = ({} as Record<string, unknown>).polluted;
    const r = applyJsonRenderStreamPatches(emptyStreamingSpec(), [
      { op: 'add', path: '/__proto__/polluted', value: true },
      { op: 'add', path: '/constructor/prototype/polluted', value: true },
      { op: 'add', path: '/elements/~0proto/x', value: 1 },
    ]);
    // All three are unsafe (the third decodes to a literal segment that is fine,
    // but the first two must be skipped). Critically, Object.prototype is clean.
    expect(({} as Record<string, unknown>).polluted).toBe(before);
    expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
    // The two __proto__/constructor patches are skipped.
    expect(r.skipped).toBeGreaterThanOrEqual(2);
  });
});
