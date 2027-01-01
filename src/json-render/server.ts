import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildAppHtml } from '@json-render/mcp/build-app-html';
import {
  applySpecPatch,
  getByPath,
  parseSpecStreamLine,
  setByPath,
  type Spec,
  type SpecStreamLine,
} from '@json-render/core';
import { allComponentDefinitions, catalog, validateShadcnElementProps, type JsonRenderIssue } from './catalog.js';
import { BINDING_ONLY_PROPS, findUnknownDirectiveKey, isDynamicPropValue } from './directives.js';
import { contentHeightReporterTag } from '../shared/content-height-reporter.js';
import type { CanvasThemeName } from '../shared/themes.js';

export interface JsonRenderSpec {
  root: string;
  elements: Record<string, unknown>;
  state?: Record<string, unknown>;
}

export interface JsonRenderNodeInput {
  title?: string;
  spec: unknown;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  strictSize?: boolean;
}

export interface GraphNodeInput {
  title?: string;
  graphType: string;
  data: Array<Record<string, unknown>>;
  xKey?: string;
  yKey?: string;
  zKey?: string;
  nameKey?: string;
  valueKey?: string;
  axisKey?: string;
  metrics?: string[];
  series?: string[];
  barKey?: string;
  lineKey?: string;
  aggregate?: 'sum' | 'count' | 'avg';
  color?: string;
  colorBy?: 'series' | 'category' | 'value' | 'none';
  highlight?: number | 'max' | 'min' | null;
  barColor?: string;
  lineColor?: string;
  labelKey?: string;
  beforeKey?: string;
  afterKey?: string;
  beforeLabel?: string;
  afterLabel?: string;
  targetKey?: string;
  rangesKey?: string;
  sort?: 'asc' | 'desc' | 'none';
  fill?: boolean;
  showEndDot?: boolean;
  showMinMax?: boolean;
  showValue?: boolean;
  colorByDirection?: boolean;
  height?: number;
  showLegend?: boolean;
  showLabels?: boolean;
  x?: number;
  y?: number;
  width?: number;
  heightPx?: number;
  strictSize?: boolean;
}

export const JSON_RENDER_NODE_SIZE = { width: 840, height: 620 };
export const GRAPH_NODE_SIZE = { width: 760, height: 520 };

export type GraphChartType =
  | 'LineChart'
  | 'BarChart'
  | 'PieChart'
  | 'AreaChart'
  | 'ScatterChart'
  | 'RadarChart'
  | 'StackedBarChart'
  | 'ComposedChart'
  | 'Sparkline'
  | 'DotPlot'
  | 'BulletChart'
  | 'Slopegraph';

const GRAPH_TYPE_ALIASES: Record<string, GraphChartType> = {
  line: 'LineChart',
  linechart: 'LineChart',
  chart: 'LineChart',
  graph: 'LineChart',
  bar: 'BarChart',
  barchart: 'BarChart',
  pie: 'PieChart',
  piechart: 'PieChart',
  area: 'AreaChart',
  areachart: 'AreaChart',
  scatter: 'ScatterChart',
  scatterchart: 'ScatterChart',
  scatterplot: 'ScatterChart',
  radar: 'RadarChart',
  radarchart: 'RadarChart',
  stackedbar: 'StackedBarChart',
  stackedbarchart: 'StackedBarChart',
  stack: 'StackedBarChart',
  composed: 'ComposedChart',
  composedchart: 'ComposedChart',
  combo: 'ComposedChart',
  combochart: 'ComposedChart',
  sparkline: 'Sparkline',
  spark: 'Sparkline',
  dotplot: 'DotPlot',
  dot: 'DotPlot',
  cleveland: 'DotPlot',
  bullet: 'BulletChart',
  bulletchart: 'BulletChart',
  slopegraph: 'Slopegraph',
  slope: 'Slopegraph',
};

const COERCIBLE_STRING_PROPS = [
  'title',
  'text',
  'message',
  'label',
  'name',
  'content',
  'description',
  'placeholder',
] as const;

let rebuildInFlight: Promise<void> | null = null;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function hasString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function bundleDir(): string {
  const candidates = [
    join(import.meta.dir, '..', '..', 'dist', 'json-render'),
    join(process.cwd(), 'dist', 'json-render'),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, 'index.js'))) return dir;
  }
  return candidates[candidates.length - 1];
}

export function escapeInlineScriptSource(source: string): string {
  return source.replace(/<\/script/gi, '<\\/script');
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function buildErrorHtml(message: string): string {
  const safe = escapeHtml(message);
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>PMX Canvas json-render error</title>
  </head>
  <body style="margin:0;background:#0b1120;color:#f8fafc;font:14px/1.5 system-ui,sans-serif;">
    <main style="padding:20px;">
      <h1 style="margin:0 0 10px;font-size:16px;">json-render unavailable</h1>
      <pre style="white-space:pre-wrap;margin:0;">${safe}</pre>
    </main>
  </body>
</html>`;
}

function rebuildJsonRenderBundle(): Promise<void> {
  if (rebuildInFlight) return rebuildInFlight;
  rebuildInFlight = new Promise<void>((resolvePromise) => {
    const child = spawn('bun', ['run', 'build:json-render'], {
      cwd: join(import.meta.dir, '..', '..'),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 60_000);
    child.on('close', () => {
      clearTimeout(timer);
      rebuildInFlight = null;
      resolvePromise();
    });
    child.on('error', () => {
      clearTimeout(timer);
      rebuildInFlight = null;
      resolvePromise();
    });
  });
  return rebuildInFlight;
}

async function ensureJsonRenderBundle(): Promise<void> {
  const dir = bundleDir();
  const jsPath = join(dir, 'index.js');
  const cssPath = join(dir, 'index.css');
  // The renderer bundle is shipped in dist/ and built explicitly via bun run build.
  // Avoid live source-vs-dist rebuild checks here because Bun's bundler can stall on
  // the @json-render/shadcn dependency graph during request-time viewer generation.
  const needsBuild =
    !existsSync(jsPath) || !existsSync(cssPath) || process.env.PMX_CANVAS_FORCE_JSON_RENDER_REBUILD === '1';

  if (needsBuild && existsSync(join(import.meta.dir, '..', '..', 'scripts/build-json-render.sh'))) {
    await rebuildJsonRenderBundle();
  }
}

function formatValidationError(
  error: { issues?: Array<{ path?: PropertyKey[]; message?: string }> } | undefined,
): string {
  const issues = Array.isArray(error?.issues) ? error.issues : [];
  if (issues.length === 0) return 'Invalid json-render spec.';

  const summary = issues
    .slice(0, 5)
    .map((issue) => {
      const path = Array.isArray(issue.path) && issue.path.length > 0 ? issue.path.join('.') : 'spec';
      return `${path}: ${issue.message ?? 'invalid value'}`;
    })
    .join('; ');

  const extra = issues.length > 5 ? `; +${issues.length - 5} more issue(s)` : '';
  return `Invalid json-render spec: ${summary}${extra}`;
}

function stripNullishDeep(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    return value.map((item) => stripNullishDeep(item)).filter((item) => item !== undefined);
  }
  const record = asRecord(value);
  if (!record) return value;
  return Object.fromEntries(
    Object.entries(record).flatMap(([key, nested]) => {
      const normalized = stripNullishDeep(nested);
      return normalized === undefined ? [] : [[key, normalized]];
    }),
  );
}

/** Select and Radio options are plain strings. Reject a value that its label would replace. */
function normalizeOptionLabels(path: string, type: string, options: unknown[]): string[] {
  const lost: Array<{ label: string; value: string }> = [];
  const labels = options.map((item, index) => {
    if (hasString(item)) return item;
    const record = asRecord(item);
    const raw = record ? record.value : item;
    const value = typeof raw === 'object' ? JSON.stringify(raw) : String(raw ?? '');
    const label = [record?.label, value].find(hasString) ?? `Option ${index + 1}`;
    if (record?.value !== undefined && value !== label) lost.push({ label, value });
    return label;
  });
  if (lost.length > 0) {
    const shown = lost.slice(0, 3);
    throw new Error(
      `${path}: ${type} options are plain strings, so ${lost.length} option value(s) would be lost: ${shown
        .map(({ label, value }) => `"${label}" (${JSON.stringify(value)})`)
        .join(', ')}${lost.length > shown.length ? ', …' : ''}. ` +
        `If the label can be the value, pass strings: "options": ${JSON.stringify(shown.map(({ label }) => label))}. ` +
        `To keep both, use a ToggleGroup with "items": ${JSON.stringify(shown)}. ` +
        `Its values must be non-empty strings, and its heading goes in a separate Text element.`,
    );
  }
  return labels;
}

function normalizeItemArray(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((item, index) => {
    if (hasString(item)) return { label: item, value: item };
    const record = asRecord(item);
    const label = hasString(record?.label) ? record.label : hasString(record?.text) ? record.text : null;
    const resolvedValue = hasString(record?.value) ? record.value : (label ?? `option-${index + 1}`);
    return {
      label: label ?? resolvedValue,
      value: resolvedValue,
    };
  });
}

/** ToggleGroup and ButtonGroup values are strings. Keep an authored number as text. */
function normalizeChoiceArray(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return normalizeItemArray(
    value.map((item) => {
      if (typeof item === 'number') return String(item);
      const record = asRecord(item);
      return typeof record?.value === 'number' ? { ...record, value: String(record.value) } : item;
    }),
  );
}

function normalizeStringMatrix(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? '')) : [String(row ?? '')]));
}

function normalizeButtonVariant(value: unknown): unknown {
  if (value === 'default') return 'primary';
  if (value === 'outline') return 'secondary';
  if (value === 'destructive') return 'danger';
  return value;
}

function deriveElementName(elementKey: string): string {
  const normalized = elementKey.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return normalized || 'field';
}

const COMPONENT_KEYS = Object.keys(allComponentDefinitions);
const TYPE_ALIASES: Record<string, string> = {
  NativePanel: 'Card',
  Panel: 'Card',
  Container: 'Stack',
  Section: 'Card',
  FormField: 'Input',
  Paragraph: 'Text',
  Label: 'Text',
  Header: 'Heading',
  Title: 'Heading',
  Chart: 'LineChart',
  Line: 'LineChart',
  Graph: 'LineChart',
  Bar: 'BarChart',
  Pie: 'PieChart',
};
let canonicalTypeMap: Map<string, string> | null = null;

function buildCanonicalTypeMap(componentKeys: string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const key of componentKeys) {
    map.set(key.toLowerCase().replace(/[-_\s]/g, ''), key);
  }
  for (const [alias, canonical] of Object.entries(TYPE_ALIASES)) {
    map.set(alias.toLowerCase().replace(/[-_\s]/g, ''), canonical);
  }
  return map;
}

function normalizeElementType(rawType: string): string {
  if (COMPONENT_KEYS.includes(rawType)) return rawType;
  if (!canonicalTypeMap) canonicalTypeMap = buildCanonicalTypeMap(COMPONENT_KEYS);
  const normalized = rawType.toLowerCase().replace(/[-_\s]/g, '');
  return canonicalTypeMap.get(normalized) ?? 'Card';
}

function normalizeElementProps(
  elementKey: string,
  type: string,
  rawProps: Record<string, unknown>,
): Record<string, unknown> {
  const props = (stripNullishDeep(rawProps) as Record<string, unknown> | undefined) ?? {};

  for (const key of COERCIBLE_STRING_PROPS) {
    if (key in props && typeof props[key] !== 'string' && props[key] !== undefined && !isDynamicPropValue(props[key])) {
      props[key] = String(props[key]);
    }
  }

  if (!hasString(props.name) && ['Input', 'Textarea', 'Select', 'Checkbox', 'Radio', 'Switch'].includes(type)) {
    props.name = deriveElementName(elementKey);
  }

  if (!hasString(props.text) && hasString(props.content) && ['Text', 'Heading', 'Badge'].includes(type)) {
    props.text = props.content;
  }

  if (type === 'Badge') {
    if (!hasString(props.text) && hasString(props.label)) {
      props.text = props.label;
    }
    // Drop the legacy alias once it's been migrated so the persisted spec
    // contains exactly one of `text` or `label` rather than both. Keeps
    // saved canvases tidy and prevents future stricter validators from
    // flagging the old key as unknown.
    if ('label' in props) {
      delete props.label;
    }
  }

  if (type === 'Select' || type === 'Radio') {
    if (!Array.isArray(props.options) && Array.isArray(props.items)) {
      props.options = normalizeOptionLabels(`elements.${elementKey}.props.items`, type, props.items);
    } else if (Array.isArray(props.options)) {
      props.options = normalizeOptionLabels(`elements.${elementKey}.props.options`, type, props.options);
    }
  }

  if (type === 'ToggleGroup') {
    if (!Array.isArray(props.items) && Array.isArray(props.options)) {
      props.items = normalizeChoiceArray(props.options);
    } else if (Array.isArray(props.items)) {
      props.items = normalizeChoiceArray(props.items);
    }
  }

  if (type === 'ButtonGroup') {
    if (!Array.isArray(props.buttons) && Array.isArray(props.items)) {
      props.buttons = normalizeChoiceArray(props.items);
    } else if (!Array.isArray(props.buttons) && Array.isArray(props.options)) {
      props.buttons = normalizeChoiceArray(props.options);
    } else if (Array.isArray(props.buttons)) {
      props.buttons = normalizeChoiceArray(props.buttons);
    }
  }

  if (type === 'DropdownMenu') {
    if (!Array.isArray(props.items) && Array.isArray(props.options)) {
      props.items = normalizeItemArray(props.options);
    } else if (Array.isArray(props.items)) {
      props.items = normalizeItemArray(props.items);
    }
  }

  if (type === 'Tabs') {
    if (!Array.isArray(props.tabs) && Array.isArray(props.items)) {
      props.tabs = normalizeItemArray(props.items);
    } else if (Array.isArray(props.tabs)) {
      props.tabs = normalizeItemArray(props.tabs);
    }
  }

  if (type === 'Button') {
    props.variant = normalizeButtonVariant(props.variant);
  }

  if (type === 'Table') {
    // Table arrays are positional. Read them before null filtering shifts cells left.
    if (Array.isArray(rawProps.columns)) {
      props.columns = rawProps.columns.map((column) => String(column ?? ''));
    }
    if (Array.isArray(rawProps.rows)) {
      props.rows = normalizeStringMatrix(rawProps.rows);
    }
  }

  return props;
}

function normalizeSpec(spec: Record<string, unknown>): Record<string, unknown> {
  const elements = asRecord(spec.elements);
  if (!elements) return spec;

  let changed = false;
  const normalizedElements: Record<string, unknown> = {};

  for (const [elementKey, rawElement] of Object.entries(elements)) {
    const element = asRecord(rawElement);
    if (!element || typeof element.type !== 'string') {
      normalizedElements[elementKey] = rawElement;
      continue;
    }

    const resolvedType = normalizeElementType(element.type);
    const rawProps = asRecord(element.props) ?? {};
    const normalizedProps = normalizeElementProps(elementKey, resolvedType, rawProps);
    const normalizedChildren = Array.isArray(element.children)
      ? element.children.filter((child: unknown) => typeof child === 'string')
      : [];
    const elementChanged =
      resolvedType !== element.type ||
      JSON.stringify(normalizedProps) !== JSON.stringify(rawProps) ||
      !('visible' in element) ||
      !('on' in element) ||
      !Array.isArray(element.children) ||
      normalizedChildren.length !== element.children.length;

    normalizedElements[elementKey] = elementChanged
      ? {
          ...element,
          type: resolvedType,
          props: normalizedProps,
          visible: 'visible' in element ? element.visible : true,
          // The schema requires `on` (event→action bindings); default to an
          // empty bindings object when absent so specs without any actions
          // still validate (most elements have no `on`). Mirrors `visible`.
          on: 'on' in element ? element.on : {},
          children: normalizedChildren,
        }
      : rawElement;
    changed ||= elementChanged;
  }

  return changed ? { ...spec, elements: normalizedElements } : spec;
}

/** Element keys rendered once per item of a `repeat`; a single state path would be shared by every item. */
function collectRepeatedElementKeys(elements: Record<string, unknown>): Set<string> {
  const repeated = new Set<string>();
  const visit = (key: string): void => {
    const element = asRecord(elements[key]);
    if (!element) return;
    const slots = Object.values(asRecord(element.slots) ?? {}).flat();
    for (const child of [...(Array.isArray(element.children) ? element.children : []), ...slots]) {
      if (typeof child === 'string' && !repeated.has(child)) {
        repeated.add(child);
        visit(child);
      }
    }
  };
  for (const [key, element] of Object.entries(elements)) {
    if (asRecord(element)?.repeat !== undefined) visit(key);
  }
  return repeated;
}

/**
 * Rewrite a literal value on a binding-only form prop (e.g. Input `value: "nw1 6xe"`) into
 * `{ $bindState: "/form/<element>" }` and seed that path in `state`, so the control shows the
 * value instead of rendering empty. Controls inside a repeat, or a spec whose `state.form` is not
 * an object, are left alone and still reported by `jsonRenderFormWarnings`.
 */
function bindLiteralFormValues(spec: Record<string, unknown>): Record<string, unknown> {
  const elements = asRecord(spec.elements);
  if (!elements) return spec;
  if (spec.state !== undefined && !asRecord(spec.state)) return spec;
  const state = asRecord(spec.state) ?? {};
  if (state.form !== undefined && !asRecord(state.form)) return spec;
  const form: Record<string, unknown> = { ...(asRecord(state.form) ?? {}) };
  const repeated = collectRepeatedElementKeys(elements);
  const nextElements: Record<string, unknown> = { ...elements };
  let changed = false;

  for (const [key, rawElement] of Object.entries(elements)) {
    const element = asRecord(rawElement);
    const prop = typeof element?.type === 'string' ? BINDING_ONLY_PROPS[element.type] : undefined;
    const props = asRecord(element?.props);
    if (!element || !prop || !props || repeated.has(key)) continue;
    const value = props[prop];
    if (value === undefined || asRecord(value)) continue;
    const base = deriveElementName(key);
    let field = base;
    for (let n = 2; field in form; n++) field = `${base}-${n}`;
    form[field] = value;
    nextElements[key] = { ...element, props: { ...props, [prop]: { $bindState: `/form/${field}` } } };
    changed = true;
  }

  return changed ? { ...spec, state: { ...state, form }, elements: nextElements } : spec;
}

/** Number choices become text, so their initial number must too or the card opens with nothing selected. */
function bindNumberChoices(spec: Record<string, unknown>, authored: Record<string, unknown>): Record<string, unknown> {
  let state = spec.state;
  for (const [key, rawElement] of Object.entries(asRecord(spec.elements) ?? {})) {
    const element = asRecord(rawElement);
    if (element?.type !== 'ToggleGroup' && element?.type !== 'ButtonGroup') continue;
    const source = asRecord(asRecord(authored[key])?.props);
    const choices = [source?.items, source?.options, source?.buttons].filter(Array.isArray).flat();
    if (!choices.some((item) => typeof (asRecord(item)?.value ?? item) === 'number')) continue;
    const path = asRecord(asRecord(element.props)?.[BINDING_ONLY_PROPS[element.type]!])?.$bindState;
    const initial = hasString(path) && asRecord(state) ? getByPath(state, path) : undefined;
    if (!hasString(path) || typeof initial !== 'number') continue;
    const next = structuredClone(asRecord(state)!);
    setByPath(next, path, String(initial));
    state = next;
  }
  return state === spec.state ? spec : { ...spec, state };
}

function isBareJsonRenderElement(spec: Record<string, unknown>): boolean {
  return typeof spec.type === 'string' && !('root' in spec) && !('elements' in spec);
}

function normalizeJsonRenderInput(spec: unknown): unknown {
  const specRecord = asRecord(spec);
  if (!specRecord || !isBareJsonRenderElement(specRecord)) return spec;

  return {
    root: 'root',
    elements: {
      root: {
        ...specRecord,
        visible: 'visible' in specRecord ? specRecord.visible : true,
        on: 'on' in specRecord ? specRecord.on : {},
        children: Array.isArray(specRecord.children)
          ? specRecord.children.filter((child: unknown) => typeof child === 'string')
          : [],
      },
    },
  };
}

export function inferJsonRenderNodeTitle(spec: JsonRenderSpec, fallback = 'json-render'): string {
  const rootElement = asRecord(spec.elements[spec.root]);
  const rootProps = asRecord(rootElement?.props);
  const title = rootProps?.title ?? rootProps?.text ?? rootElement?.type;
  return typeof title === 'string' && title.trim().length > 0 ? title.trim() : fallback;
}

export function normalizeAndValidateJsonRenderSpec(spec: unknown): JsonRenderSpec {
  const specRecord = asRecord(normalizeJsonRenderInput(spec));
  const elementsRecord = asRecord(specRecord?.elements);
  if (!specRecord || typeof specRecord.root !== 'string' || !elementsRecord) {
    throw new Error(
      'Missing root and elements in spec. Pass a complete {root, elements} document, or a single bare component object with a type field.',
    );
  }
  if (!Object.hasOwn(elementsRecord, specRecord.root)) {
    throw new Error(`Spec root "${specRecord.root}" must name an element in elements.`);
  }

  // Reject an unrecognized $-keyed expression object in any element prop BEFORE
  // normalization can string-coerce it to "[object Object]" (the reported $path
  // symptom). The error names the offending key and points at $state, the
  // correct path-read binding.
  for (const [elementKey, rawElement] of Object.entries(elementsRecord)) {
    const props = asRecord(asRecord(rawElement)?.props);
    if (!props) continue;
    for (const [propKey, propValue] of Object.entries(props)) {
      const unknownKey = findUnknownDirectiveKey(propValue);
      if (unknownKey) {
        throw new Error(
          `Unknown directive "${unknownKey}" on elements.${elementKey}.props.${propKey}. Valid directives are $format, $math, $concat, $count, $truncate, $pluralize, $join; to read a value from state by path use { "$state": "/path" } (there is no $path directive).`,
        );
      }
    }
  }

  const normalizedSpec = bindNumberChoices(bindLiteralFormValues(normalizeSpec(specRecord)), elementsRecord);
  const validation = catalog.validate(normalizedSpec);
  if (!validation.success || !validation.data) {
    throw new Error(formatValidationError(validation.error));
  }

  const propsValidation = validateShadcnElementProps(validation.data);
  if (!propsValidation.success || !propsValidation.data) {
    throw new Error(formatValidationError(propsValidation.error));
  }

  return propsValidation.data as JsonRenderSpec;
}

/** Binding-only form props that normalization could not bind (see bindLiteralFormValues). */
export function jsonRenderFormWarnings(spec: JsonRenderSpec): string[] {
  const warnings: string[] = [];
  for (const [key, rawElement] of Object.entries(spec.elements)) {
    const element = asRecord(rawElement);
    const type = typeof element?.type === 'string' ? element.type : '';
    const prop = BINDING_ONLY_PROPS[type];
    if (!prop) continue;
    const value = asRecord(element?.props)?.[prop];
    if (value === undefined || value === null) continue;
    const expression = asRecord(value);
    if (hasString(expression?.$bindState) || hasString(expression?.$bindItem)) continue;
    warnings.push(
      `elements.${key}.props.${prop}: ${type} ignores an unbound ${prop}. PMX binds literal values automatically, but not $state or other expressions, controls inside a repeat, or specs whose state.form is not an object. Use { "$bindState": "/form/field" } and seed spec.state.form.field with the initial value; inside a repeat use $bindItem with seeded item data.${type === 'Tabs' ? ' For an uncontrolled initial tab, use defaultValue instead.' : ''}`,
    );
  }
  return warnings;
}

export function normalizeGraphType(value: string): GraphChartType {
  const normalized = value.toLowerCase().replace(/[-_\s]/g, '');
  if (!Object.hasOwn(GRAPH_TYPE_ALIASES, normalized)) throw new Error(`Unknown graphType "${value}".`);
  return GRAPH_TYPE_ALIASES[normalized]!;
}

function inferKeysFromData(data: Array<Record<string, unknown>>, exclude: string[] = []): string[] {
  const first = data[0];
  if (!first) return [];
  return Object.keys(first).filter((key) => !exclude.includes(key));
}

function collectDataKeys(data: Array<Record<string, unknown>>): Set<string> {
  const keys = new Set<string>();
  for (const row of data) {
    for (const key of Object.keys(row)) keys.add(key);
  }
  return keys;
}

/**
 * Pick the first candidate key that actually exists in the data. Lets a chart
 * accept a conventional synonym (e.g. a bullet chart's "actual" measure as well
 * as "value") without an explicit valueKey, instead of failing the data-key
 * check on a reasonable guess.
 */
function firstPresentDataKey(data: Array<Record<string, unknown>>, candidates: string[]): string | undefined {
  const keys = collectDataKeys(data);
  return candidates.find((key) => keys.has(key));
}

function assertGraphDataKeys(
  data: Array<Record<string, unknown>>,
  chartType: GraphChartType,
  chartProps: Record<string, unknown>,
): void {
  const available = collectDataKeys(data);
  const required = new Set<string>();

  const addString = (value: unknown): void => {
    if (typeof value === 'string' && value.length > 0) required.add(value);
  };
  const addStringList = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    for (const item of value) addString(item);
  };

  switch (chartType) {
    case 'PieChart':
      addString(chartProps.nameKey);
      addString(chartProps.valueKey);
      break;
    case 'ScatterChart':
      addString(chartProps.xKey);
      addString(chartProps.yKey);
      addString(chartProps.zKey);
      break;
    case 'RadarChart':
      addString(chartProps.axisKey);
      addStringList(chartProps.metrics);
      break;
    case 'StackedBarChart':
      addString(chartProps.xKey);
      addStringList(chartProps.series);
      break;
    case 'ComposedChart':
      addString(chartProps.xKey);
      addString(chartProps.barKey);
      addString(chartProps.lineKey);
      break;
    case 'Sparkline':
      addString(chartProps.valueKey);
      break;
    case 'DotPlot':
      addString(chartProps.labelKey);
      addString(chartProps.valueKey);
      break;
    case 'BulletChart':
      addString(chartProps.labelKey);
      addString(chartProps.valueKey);
      addString(chartProps.targetKey);
      addString(chartProps.rangesKey);
      break;
    case 'Slopegraph':
      addString(chartProps.labelKey);
      addString(chartProps.beforeKey);
      addString(chartProps.afterKey);
      break;
    case 'AreaChart':
    case 'BarChart':
    case 'LineChart':
      addString(chartProps.xKey);
      addString(chartProps.yKey);
      break;
  }

  const missing = [...required].filter((key) => !available.has(key));
  if (missing.length === 0) return;
  const availableList = [...available].sort().join(', ') || '(none)';
  throw new Error(
    `Graph data key mismatch for ${chartType}: missing ${missing.join(', ')}. Available keys: ${availableList}.`,
  );
}

export function buildGraphSpec(input: GraphNodeInput): JsonRenderSpec {
  const title = input.title?.trim() || 'Graph';
  const chartType = normalizeGraphType(input.graphType);
  if (!Array.isArray(input.data)) {
    throw new Error('Graph data must be an array of objects.');
  }
  if (input.data.length === 0) throw new Error('Graph data must contain at least one row.');

  const chartProps: Record<string, unknown> = {
    data: input.data,
    ...(typeof input.height === 'number' ? { height: input.height } : {}),
  };

  switch (chartType) {
    case 'PieChart': {
      chartProps.nameKey = input.nameKey ?? 'name';
      chartProps.valueKey = input.valueKey ?? 'value';
      chartProps.showLegend = input.showLegend !== false;
      chartProps.showLabels = input.showLabels !== false;
      break;
    }
    case 'ScatterChart': {
      chartProps.xKey = input.xKey ?? 'x';
      chartProps.yKey = input.yKey ?? 'y';
      chartProps.zKey = input.zKey ?? null;
      chartProps.color = input.color ?? null;
      break;
    }
    case 'RadarChart': {
      const axisKey = input.axisKey ?? input.xKey ?? 'axis';
      const metrics = input.metrics?.length ? input.metrics : inferKeysFromData(input.data, [axisKey]);
      if (metrics.length === 0) {
        throw new Error(
          'RadarChart requires at least one metric key (provide `metrics` or include numeric columns in `data`).',
        );
      }
      chartProps.axisKey = axisKey;
      chartProps.metrics = metrics;
      chartProps.showLegend = input.showLegend !== false;
      break;
    }
    case 'StackedBarChart': {
      const xKey = input.xKey ?? 'label';
      const series = input.series?.length ? input.series : inferKeysFromData(input.data, [xKey]);
      if (series.length === 0) {
        throw new Error(
          'StackedBarChart requires at least one series key (provide `series` or include numeric columns in `data`).',
        );
      }
      chartProps.xKey = xKey;
      chartProps.series = series;
      chartProps.aggregate = input.aggregate ?? null;
      chartProps.showLegend = input.showLegend !== false;
      break;
    }
    case 'ComposedChart': {
      chartProps.xKey = input.xKey ?? 'label';
      chartProps.barKey = input.barKey ?? input.yKey ?? 'value';
      chartProps.lineKey =
        input.lineKey ??
        inferKeysFromData(input.data, [chartProps.xKey as string, chartProps.barKey as string])[0] ??
        'rate';
      chartProps.barColor = input.barColor ?? null;
      chartProps.lineColor = input.lineColor ?? null;
      chartProps.showLegend = input.showLegend !== false;
      break;
    }
    case 'BarChart': {
      const xKey = input.xKey ?? inferKeysFromData(input.data)[0] ?? 'label';
      const yKey = input.yKey ?? inferKeysFromData(input.data, [xKey])[0] ?? 'value';
      chartProps.xKey = xKey;
      chartProps.yKey = yKey;
      chartProps.aggregate = input.aggregate ?? null;
      chartProps.color = input.color ?? null;
      chartProps.colorBy = input.colorBy ?? 'series';
      chartProps.highlight = input.highlight === undefined ? 'max' : input.highlight;
      break;
    }
    case 'Sparkline': {
      chartProps.valueKey = input.valueKey ?? input.yKey ?? 'value';
      chartProps.color = input.color ?? null;
      chartProps.fill = input.fill ?? null;
      chartProps.showEndDot = input.showEndDot ?? null;
      chartProps.showMinMax = input.showMinMax ?? null;
      chartProps.showValue = input.showValue ?? null;
      break;
    }
    case 'DotPlot': {
      chartProps.labelKey = input.labelKey ?? input.xKey ?? 'label';
      chartProps.valueKey = input.valueKey ?? input.yKey ?? 'value';
      chartProps.color = input.color ?? null;
      chartProps.sort = input.sort ?? null;
      break;
    }
    case 'BulletChart': {
      chartProps.labelKey = input.labelKey ?? input.xKey ?? null;
      // The measure column is conventionally "value", but bullet charts also
      // call it "actual" — accept either when no valueKey is given.
      chartProps.valueKey =
        input.valueKey ?? input.yKey ?? firstPresentDataKey(input.data, ['value', 'actual']) ?? 'value';
      chartProps.targetKey = input.targetKey ?? null;
      chartProps.rangesKey = input.rangesKey ?? null;
      chartProps.color = input.color ?? null;
      break;
    }
    case 'Slopegraph': {
      chartProps.labelKey = input.labelKey ?? 'label';
      chartProps.beforeKey = input.beforeKey ?? 'before';
      chartProps.afterKey = input.afterKey ?? 'after';
      chartProps.beforeLabel = input.beforeLabel ?? null;
      chartProps.afterLabel = input.afterLabel ?? null;
      chartProps.color = input.color ?? null;
      chartProps.colorByDirection = input.colorByDirection ?? null;
      break;
    }
    case 'AreaChart':
    case 'LineChart':
    default: {
      const xKey = input.xKey ?? inferKeysFromData(input.data)[0] ?? 'label';
      const yKey = input.yKey ?? inferKeysFromData(input.data, [xKey])[0] ?? 'value';
      chartProps.xKey = xKey;
      chartProps.yKey = yKey;
      chartProps.aggregate = input.aggregate ?? null;
      chartProps.color = input.color ?? null;
      break;
    }
  }

  assertGraphDataKeys(input.data, chartType, chartProps);

  return normalizeAndValidateJsonRenderSpec({
    root: 'card',
    elements: {
      card: {
        type: 'Card',
        props: {
          title,
          description: null,
          maxWidth: 'full',
          centered: false,
        },
        children: ['chart'],
      },
      chart: {
        type: chartType,
        props: chartProps,
        children: [],
      },
    },
  });
}

export function buildGraphConfig(input: GraphNodeInput): Record<string, unknown> {
  const title = input.title?.trim() || 'Graph';
  return {
    title,
    graphType: input.graphType,
    data: input.data,
    ...(input.xKey ? { xKey: input.xKey } : {}),
    ...(input.yKey ? { yKey: input.yKey } : {}),
    ...(input.zKey ? { zKey: input.zKey } : {}),
    ...(input.nameKey ? { nameKey: input.nameKey } : {}),
    ...(input.valueKey ? { valueKey: input.valueKey } : {}),
    ...(input.axisKey ? { axisKey: input.axisKey } : {}),
    ...(input.metrics?.length ? { metrics: input.metrics } : {}),
    ...(input.series?.length ? { series: input.series } : {}),
    ...(input.barKey ? { barKey: input.barKey } : {}),
    ...(input.lineKey ? { lineKey: input.lineKey } : {}),
    ...(input.aggregate ? { aggregate: input.aggregate } : {}),
    ...(input.color ? { color: input.color } : {}),
    ...(input.colorBy ? { colorBy: input.colorBy } : {}),
    ...(input.highlight !== undefined ? { highlight: input.highlight } : {}),
    ...(input.barColor ? { barColor: input.barColor } : {}),
    ...(input.lineColor ? { lineColor: input.lineColor } : {}),
    ...(input.labelKey ? { labelKey: input.labelKey } : {}),
    ...(input.beforeKey ? { beforeKey: input.beforeKey } : {}),
    ...(input.afterKey ? { afterKey: input.afterKey } : {}),
    ...(input.beforeLabel ? { beforeLabel: input.beforeLabel } : {}),
    ...(input.afterLabel ? { afterLabel: input.afterLabel } : {}),
    ...(input.targetKey ? { targetKey: input.targetKey } : {}),
    ...(input.rangesKey ? { rangesKey: input.rangesKey } : {}),
    ...(input.sort ? { sort: input.sort } : {}),
    ...(typeof input.fill === 'boolean' ? { fill: input.fill } : {}),
    ...(typeof input.showEndDot === 'boolean' ? { showEndDot: input.showEndDot } : {}),
    ...(typeof input.showMinMax === 'boolean' ? { showMinMax: input.showMinMax } : {}),
    ...(typeof input.showValue === 'boolean' ? { showValue: input.showValue } : {}),
    ...(typeof input.colorByDirection === 'boolean' ? { colorByDirection: input.colorByDirection } : {}),
    ...(typeof input.height === 'number' ? { height: input.height } : {}),
    ...(typeof input.showLegend === 'boolean' ? { showLegend: input.showLegend } : {}),
    ...(typeof input.showLabels === 'boolean' ? { showLabels: input.showLabels } : {}),
  };
}

/** The minimal spec a streaming json-render node starts from before any patches. */
export function emptyStreamingSpec(): JsonRenderSpec {
  return { root: '', elements: {} };
}

const UNSAFE_PATCH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Reject JSON-Pointer paths that would let a streamed patch reach a prototype
 * chain (`__proto__`/`constructor`/`prototype`). The upstream applySpecPatch
 * walks the path with plain property assignment and has no such guard, so an
 * agent-supplied patch like `{op:'add',path:'/__proto__/x',value:...}` would
 * otherwise pollute Object.prototype server-side. Segments are JSON-Pointer
 * escaped (`~1`->`/`, `~0`->`~`); decode before comparing.
 */
function isSafePatchPath(path: string): boolean {
  for (const rawSegment of path.split('/')) {
    const segment = rawSegment.replace(/~1/g, '/').replace(/~0/g, '~');
    if (UNSAFE_PATCH_SEGMENTS.has(segment)) return false;
  }
  return true;
}

/** Accept a SpecStream item as either a raw JSONL line or a JSON-Patch object. */
function coerceStreamPatch(item: unknown): SpecStreamLine | null {
  const patch = (() => {
    if (typeof item === 'string') return parseSpecStreamLine(item);
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      if (typeof record.op === 'string' && typeof record.path === 'string') {
        return item as SpecStreamLine;
      }
    }
    return null;
  })();
  if (!patch || typeof patch.path !== 'string' || !isSafePatchPath(patch.path)) return null;
  if ((patch.op === 'move' || patch.op === 'copy') && (typeof patch.from !== 'string' || !isSafePatchPath(patch.from)))
    return null;
  return patch;
}

/**
 * Apply a batch of SpecStream patches to the current spec, accumulating the
 * result. The canvas is the source of truth — patches are applied server-side
 * and the browser only renders the current accumulated spec, so there is no
 * client-side reconciliation. Tolerant by design: malformed or inapplicable
 * patches are skipped and counted, never thrown, so a partial stream keeps
 * building toward the final spec.
 *
 * Choices that would lose their values throw at any point. `done` validates and
 * normalizes the whole spec; until then it stays as authored, because a later
 * patch may complete it. The current spec is never changed, so a throw saves nothing.
 */
export function applyJsonRenderStreamPatches(
  currentSpec: JsonRenderSpec,
  items: unknown[],
  done = false,
): { spec: JsonRenderSpec; applied: number; skipped: number } {
  // applySpecPatch edits its input.
  let spec = structuredClone(currentSpec) as Spec;
  let applied = 0;
  let skipped = 0;
  for (const item of items) {
    const patch = coerceStreamPatch(item);
    if (!patch) {
      skipped++;
      continue;
    }
    try {
      spec = applySpecPatch(spec, patch);
      applied++;
    } catch {
      // Inapplicable patch (e.g. references a not-yet-added element); skip and
      // keep streaming. A later patch may add the missing target.
      skipped++;
    }
  }
  const streamed = spec as JsonRenderSpec;
  const empty = !streamed.root && Object.keys(asRecord(streamed.elements) ?? {}).length === 0;
  try {
    if (done && !empty) return { spec: normalizeAndValidateJsonRenderSpec(streamed), applied, skipped };
    normalizeSpec({ ...streamed });
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)} Nothing from this call was saved. Send it again with corrected patches.`,
    );
  }
  return { spec: streamed, applied, skipped };
}

export function createJsonRenderNodeData(
  nodeId: string,
  title: string,
  spec: JsonRenderSpec,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    title,
    spec,
    url: `/api/canvas/json-render/view?nodeId=${encodeURIComponent(nodeId)}`,
    trustedDomain: true,
    sourceServer: 'pmx-canvas',
    hostMode: 'hosted',
    ...extra,
  };
}

/** The viewer bundle's script and stylesheet, as the viewer document inlines them. */
export async function readJsonRenderBundle(): Promise<{ js: string; css: string }> {
  await ensureJsonRenderBundle();
  const dir = bundleDir();
  const jsPath = join(dir, 'index.js');
  const cssPath = join(dir, 'index.css');
  return {
    js: readFileSync(jsPath, 'utf-8'),
    css: readFileSync(cssPath, 'utf-8'),
  };
}

export async function buildJsonRenderViewerHtml(options: {
  title: string;
  spec: JsonRenderSpec;
  theme?: CanvasThemeName | 'dark' | 'light';
  display?: 'expanded' | 'site';
  devtools?: boolean;
  nodeId?: string;
  axToken?: string;
  axState?: unknown;
  /** Independent nonce for tab-local runtime state across focus transitions. */
  stateToken?: string;
  /** Nonce for the content-height reporter so the node can grow to fit the chart. */
  frameToken?: string;
  /** When true, charts render at their natural (intrinsic) height instead of
   *  filling the viewport down — so the reported scrollHeight is stable and the
   *  node grows to it. Off for strictSize / user-resized nodes (they fill-down). */
  fitContent?: boolean;
}): Promise<string> {
  const sanitizeAxValue = (v?: string): string =>
    typeof v === 'string' ? v.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80) : '';
  try {
    const { js: jsBundle, css: cssBundle } = await readJsonRenderBundle();
    const boot = [
      `window.__PMX_CANVAS_JSON_RENDER_SPEC__ = ${JSON.stringify(options.spec)};`,
      ...(options.theme ? [`window.__PMX_CANVAS_JSON_RENDER_THEME__ = ${JSON.stringify(options.theme)};`] : []),
      ...(options.display ? [`window.__PMX_CANVAS_JSON_RENDER_DISPLAY__ = ${JSON.stringify(options.display)};`] : []),
      ...(options.devtools ? ['window.__PMX_CANVAS_JSON_RENDER_DEVTOOLS__ = true;'] : []),
      ...(options.nodeId
        ? [`window.__PMX_CANVAS_JSON_RENDER_NODE_ID__ = ${JSON.stringify(sanitizeAxValue(options.nodeId))};`]
        : []),
      ...(options.stateToken
        ? [`window.__PMX_CANVAS_UI_STATE_TOKEN__ = ${JSON.stringify(sanitizeAxValue(options.stateToken))};`]
        : []),
      ...(options.nodeId && options.axToken
        ? [
            `window.__PMX_CANVAS_AX_TOKEN__ = ${JSON.stringify(sanitizeAxValue(options.axToken))};`,
            // Read-side AX state: seed for initial render + bound under /ax for specs.
            `window.__PMX_CANVAS_AX_STATE__ = ${JSON.stringify(options.axState ?? null).replace(/</g, '\\u003c')};`,
          ]
        : []),
      ...(options.fitContent ? ['window.__PMX_CANVAS_FIT_CONTENT__ = true;'] : []),
      jsBundle,
    ].join('\n');
    // Content-height reporter: posts the viewer's natural scrollHeight so the
    // parent node grows to fit (the #48 graph-clipping fix). Shared with the html
    // surface (src/shared, no src/server import) so the two stay identical.
    const heightReporter = options.frameToken ? contentHeightReporterTag(options.frameToken) : '';
    return buildAppHtml({
      title: options.title,
      css: cssBundle,
      js: escapeInlineScriptSource(boot),
      head: `<meta name="color-scheme" content="light dark" />${heightReporter}`,
    });
  } catch (error) {
    console.error('[json-render] Failed to load viewer bundle:', error);
    return buildErrorHtml('Failed to load the json-render viewer bundle.');
  }
}
