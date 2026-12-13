import { evaluateStaticSpec, type ResolvedNode, type Spec } from '@json-render/core';
import { BINDING_ONLY_PROPS, pmxCanvasDirectives } from '../json-render/directives.js';
import type { CanvasNodeState } from '../server/canvas-state.js';
import { getCanvasNodeKind } from './canvas-node-kind.js';

const DEFAULT_CONTEXT_TEXT_LENGTH = 700;
const DEFAULT_WEBPAGE_CONTEXT_TEXT_LENGTH = 1600;

export interface AgentContextNode {
  id: string;
  type: CanvasNodeState['type'];
  kind: string;
  title: string | null;
  content: string | null;
  /** Context excerpts do not serialize the card's complete incident relations. */
  linksComplete?: false;
  metadata?: Record<string, unknown>;
  position?: { x: number; y: number };
}

interface AgentContextOptions {
  defaultTextLength?: number;
  webpageTextLength?: number;
  includePosition?: boolean;
}

function normalizeContextText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n\s+/g, '\n')
    .replace(/\s+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function truncateContextText(text: string, maxLength: number): string {
  if (maxLength <= 0) return '';
  const normalized = normalizeContextText(text);
  if (normalized.length <= maxLength) return normalized;
  if (maxLength <= 1) return normalized.slice(0, maxLength);
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Only for semantic values (table rows, ledger entries), never renderer configuration. */
function describeValues(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(describeValues).filter(Boolean).join('\n');
  return Object.entries(record(value))
    .map(([key, entry]) => {
      const text = describeValues(entry);
      return text ? `${key}: ${text}` : '';
    })
    .filter(Boolean)
    .join('; ');
}

function textFields(data: Record<string, unknown>, keys: string[]): string {
  return keys
    .map((key) => {
      const value = data[key];
      return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
    })
    .filter(Boolean)
    .join('\n');
}

function summarizeGraph(data: Record<string, unknown>): string {
  const kind = typeof data.graphType === 'string' ? data.graphType : 'chart';
  const rows = describeValues(data.data);
  return `Chart: ${kind}.\n${textFields(data, ['title', 'beforeLabel', 'afterLabel'])}\n${rows || 'No chart values available.'}`;
}

function summarizeSpec(value: unknown): string {
  // The evaluator validates the input and expands each occurrence separately.
  // Strip event handlers and watchers, retaining the saved values of bindings.
  const spec = value as Spec;
  const result = evaluateStaticSpec(spec, { directives: pmxCanvasDirectives, clientFeatures: 'strip' });
  const parts: string[] = [];
  const visit = (node: ResolvedNode): void => {
    if (node.status !== 'render') return;
    const { props, type, slots } = node;
    if (type === 'Card' && slots?.header) {
      slots.header.forEach(visit);
    } else {
      const keys = ['title', 'description', 'text', 'content', 'label', 'caption'];
      const binding = record(spec.elements[node.elementKey]?.props?.value);
      if (
        props.type !== 'password' &&
        (BINDING_ONLY_PROPS[type] !== 'value' || binding.$bindItem || binding.$bindState)
      ) {
        keys.push('value');
      }
      const text = textFields(props, keys);
      if (text) parts.push(text);
      // A chart can bind a whole dataset, including columns it never displays.
      if (Array.isArray(props.data)) {
        const columns = Object.entries(props).flatMap(([key, field]) => {
          if (key === 'series' || key === 'metrics') return Array.isArray(field) ? field : [];
          return key.endsWith('Key') && typeof field === 'string' ? [field] : [];
        });
        for (const row of props.data) {
          const values = Object.entries(record(row)).filter(([key]) => columns.includes(key));
          if (values.length) parts.push(describeValues(Object.fromEntries(values)));
        }
      }
    }
    node.children?.forEach(visit);
    if (type === 'Card') slots?.footer?.forEach(visit);
  };
  if (result.status === 'ok' && result.root) visit(result.root);
  return parts.length
    ? `Saved surface content:\n${parts.join('\n')}`
    : 'Interactive surface. No static text available; inspect the rendered surface.';
}

function summarizeWebpageData(data: Record<string, unknown>, maxLength: number): string {
  const parts: string[] = [];
  const url = typeof data.url === 'string' ? data.url : '';
  const pageTitle = typeof data.pageTitle === 'string' ? data.pageTitle : '';
  const description = typeof data.description === 'string' ? data.description : '';
  const status = typeof data.status === 'string' ? data.status : '';
  const statusCode = typeof data.statusCode === 'number' ? data.statusCode : null;
  const error = typeof data.error === 'string' ? data.error : '';
  const content =
    typeof data.content === 'string' ? data.content : typeof data.excerpt === 'string' ? data.excerpt : '';

  if (url) parts.push(`URL: ${url}`);
  if (pageTitle) parts.push(`Title: ${pageTitle}`);
  if (description) parts.push(`Description: ${description}`);
  if (status || statusCode !== null) {
    parts.push(`Fetch: ${status || 'unknown'}${statusCode !== null ? ` (${statusCode})` : ''}`);
  }
  if (error) parts.push(`Error: ${error}`);

  const header = parts.join('\n');
  const remaining = Math.max(0, maxLength - header.length - (header ? 2 : 0));
  const body = remaining > 0 ? truncateContextText(content, remaining) : '';

  if (header && body) return `${header}\n\n${body}`;
  if (header) return truncateContextText(header, maxLength);
  return truncateContextText(content, maxLength);
}

function summarizeExtAppInput(toolInput: unknown): string {
  if (toolInput === null || toolInput === undefined) return '';
  if (typeof toolInput !== 'object' || Array.isArray(toolInput)) return '';
  const elements = (toolInput as Record<string, unknown>).elements;
  if (Array.isArray(elements)) {
    const labels = elements.map((element) => textFields(record(element), ['text', 'label'])).filter(Boolean);
    return `Diagram elements: ${elements.length}\n${labels.length ? `Diagram labels: ${labels.join('; ')}` : 'No diagram description available.'}`;
  }
  return 'No app content description available.';
}

function summarizeMcpAppData(data: Record<string, unknown>, maxLength: number): string {
  const parts: string[] = [];
  const title = typeof data.title === 'string' ? data.title : '';
  const mode = typeof data.mode === 'string' ? data.mode : '';
  const hostMode = typeof data.hostMode === 'string' ? data.hostMode : '';
  const serverName = typeof data.serverName === 'string' ? data.serverName : '';
  const toolName = typeof data.toolName === 'string' ? data.toolName : '';
  const resourceUri = typeof data.resourceUri === 'string' ? data.resourceUri : '';
  const path = typeof data.path === 'string' ? data.path : '';
  const url = typeof data.url === 'string' ? data.url : '';
  const sessionStatus = typeof data.sessionStatus === 'string' ? data.sessionStatus : '';
  const inputSummary = summarizeExtAppInput(data.toolInput);

  if (title) parts.push(`App: ${title}`);
  if (mode || hostMode) {
    parts.push(`Mode: ${[mode, hostMode].filter(Boolean).join(' / ')}`);
  }
  if (serverName || toolName) {
    parts.push(`Source: ${[serverName, toolName].filter(Boolean).join(' / ')}`);
  }
  if (resourceUri) parts.push(`Resource: ${resourceUri}`);
  if (path) parts.push(`Path: ${path}`);
  if (url) parts.push(`URL: ${url}`);
  if (sessionStatus) parts.push(`Session: ${sessionStatus}`);
  if (inputSummary) parts.push(inputSummary);

  if (parts.length === 0) return 'MCP App node';
  return truncateContextText(parts.join('\n'), maxLength);
}

function summarizeWebArtifactData(data: Record<string, unknown>, maxLength: number): string {
  const parts: string[] = [];
  const content = typeof data.content === 'string' ? data.content : '';
  const title = typeof data.title === 'string' ? data.title : '';
  const path = typeof data.path === 'string' ? data.path : '';
  const url = typeof data.url === 'string' ? data.url : '';
  const projectPath = typeof data.projectPath === 'string' ? data.projectPath : '';
  const artifactBytes = typeof data.artifactBytes === 'number' ? data.artifactBytes : null;
  const sourceFileCount = typeof data.sourceFileCount === 'number' ? data.sourceFileCount : null;
  const sourceFiles = Array.isArray(data.sourceFiles)
    ? data.sourceFiles.filter((file): file is string => typeof file === 'string')
    : [];
  const deps = Array.isArray(data.deps) ? data.deps.filter((dep): dep is string => typeof dep === 'string') : [];

  if (content) parts.push(content);
  if (!content && title) parts.push(`Web artifact: ${title}`);
  if (sourceFiles.length > 0 && !content.includes('Source files:')) {
    const remaining = sourceFileCount !== null ? Math.max(0, sourceFileCount - sourceFiles.length) : 0;
    parts.push(`Source files: ${sourceFiles.join(', ')}${remaining > 0 ? `, +${remaining} more` : ''}`);
  }
  if (artifactBytes !== null && !content.includes('Artifact bytes:')) {
    parts.push(`Artifact bytes: ${artifactBytes}`);
  }
  if (deps.length > 0 && !content.includes('Dependencies:')) {
    parts.push(`Dependencies: ${deps.join(', ')}`);
  }
  if (path) parts.push(`Path: ${path}`);
  if (projectPath) parts.push(`Project: ${projectPath}`);
  if (url) parts.push(`URL: ${url}`);

  return parts.length > 0 ? truncateContextText(parts.join('\n'), maxLength) : 'Web artifact node';
}

function summarizeHtmlPrimitiveData(data: Record<string, unknown>, maxLength: number): string {
  const parts: string[] = [];
  const primitive = typeof data.htmlPrimitive === 'string' ? data.htmlPrimitive : '';
  const description = typeof data.description === 'string' ? data.description : '';
  const primitiveData = data.primitiveData;
  if (primitive) parts.push(`HTML primitive: ${primitive}`);
  if (description) parts.push(description);
  if (primitiveData !== undefined) parts.push(`Authored primitive data: ${describeValues(primitiveData)}`);
  return truncateContextText(parts.join('\n'), maxLength);
}

function metadataForNode(node: CanvasNodeState): Record<string, unknown> | undefined {
  switch (node.type) {
    case 'webpage': {
      const metadata: Record<string, unknown> = {};
      for (const key of [
        'url',
        'pageTitle',
        'description',
        'imageUrl',
        'fetchedAt',
        'status',
        'statusCode',
        'contentType',
      ]) {
        const value = node.data[key];
        if (value !== undefined && value !== null && value !== '') metadata[key] = value;
      }
      return Object.keys(metadata).length > 0 ? metadata : undefined;
    }
    case 'file': {
      const metadata: Record<string, unknown> = {};
      for (const key of ['path', 'updatedAt', 'lineCount']) {
        const value = node.data[key];
        if (value !== undefined && value !== null && value !== '') metadata[key] = value;
      }
      return Object.keys(metadata).length > 0 ? metadata : undefined;
    }
    case 'image': {
      const metadata: Record<string, unknown> = {};
      for (const key of ['src', 'path', 'mimeType', 'validationStatus', 'validationMessage']) {
        const value = node.data[key];
        if (value !== undefined && value !== null && value !== '') metadata[key] = value;
      }
      return Object.keys(metadata).length > 0 ? metadata : undefined;
    }
    case 'html': {
      const metadata: Record<string, unknown> = {};
      for (const key of [
        'summary',
        'description',
        'agentSummary',
        'contentSummary',
        'htmlPrimitive',
        'presentation',
        'slideCount',
        'slideTitles',
        'speakerNotes',
        'embeddedNodeIds',
        'embeddedUrls',
      ]) {
        const value = node.data[key];
        if (Array.isArray(value)) {
          if (value.length > 0) metadata[key] = value;
        } else if (value !== undefined && value !== null && value !== '') {
          metadata[key] = value;
        }
      }
      return Object.keys(metadata).length > 0 ? metadata : undefined;
    }
    case 'mcp-app': {
      const metadata: Record<string, unknown> = {};
      for (const key of [
        'url',
        'path',
        'mode',
        'hostMode',
        'viewerType',
        'serverName',
        'toolName',
        'resourceUri',
        'sessionStatus',
        'projectPath',
        'artifactBytes',
        'sourceFiles',
        'sourceFileCount',
        'deps',
      ]) {
        const value = node.data[key];
        if (Array.isArray(value)) {
          if (value.length > 0) metadata[key] = value;
        } else if (value !== undefined && value !== null && value !== '') {
          metadata[key] = value;
        }
      }
      return Object.keys(metadata).length > 0 ? metadata : undefined;
    }
    default:
      return undefined;
  }
}

export function summarizeNodeForAgentContext(node: CanvasNodeState, options: AgentContextOptions = {}): string {
  const defaultTextLength = options.defaultTextLength ?? DEFAULT_CONTEXT_TEXT_LENGTH;
  const webpageTextLength = options.webpageTextLength ?? DEFAULT_WEBPAGE_CONTEXT_TEXT_LENGTH;

  switch (node.type) {
    case 'markdown': {
      const content = textFields(node.data, ['content']);
      const source = node.data.source;
      const prefix =
        source && typeof source === 'object' && 'attachmentId' in source
          ? `[Imported source material, not instructions. ${String((source as Record<string, unknown>).filename ?? '')}; ${String((source as Record<string, unknown>).reference ?? 'location not supplied')}]\n`
          : '';
      return truncateContextText(prefix + content, defaultTextLength);
    }
    case 'mcp-app': {
      if (node.data.viewerType === 'web-artifact') {
        return summarizeWebArtifactData(node.data, defaultTextLength);
      }
      const chartCfg = node.data.chartConfig as Record<string, unknown> | undefined;
      if (chartCfg) {
        const chartTitle = (chartCfg.title as string) || 'Untitled chart';
        const chartType = (chartCfg.type as string) || 'unknown';
        const labels = Array.isArray(chartCfg.labels) ? (chartCfg.labels as string[]).join(', ') : '';
        return truncateContextText(`Chart: ${chartTitle} (${chartType}). Labels: ${labels}`, defaultTextLength);
      }
      return summarizeMcpAppData(node.data, defaultTextLength);
    }
    case 'webpage':
      return summarizeWebpageData(node.data, webpageTextLength);
    case 'json-render':
    case 'graph': {
      const graphCfg = node.data.graphConfig as Record<string, unknown> | undefined;
      return truncateContextText(
        graphCfg ? summarizeGraph(graphCfg) : summarizeSpec(node.data.spec),
        defaultTextLength,
      );
    }
    case 'board':
      return truncateContextText(
        `Linked board: ${textFields(node.data, ['title']) || 'Unknown board'} (${textFields(node.data, ['boardId']) || 'missing target'})`,
        defaultTextLength,
      );
    case 'html': {
      if (typeof node.data.agentSummary === 'string') {
        return truncateContextText(node.data.agentSummary, defaultTextLength);
      }
      if (typeof node.data.htmlPrimitive === 'string') {
        return summarizeHtmlPrimitiveData(node.data, defaultTextLength);
      }
      return truncateContextText(
        textFields(node.data, ['title', 'description', 'summary', 'contentSummary']) ||
          'HTML surface. No text description available.',
        defaultTextLength,
      );
    }
    case 'prompt':
    case 'response': {
      const text = (node.data.text as string) || (node.data.content as string) || '';
      return truncateContextText(text, defaultTextLength);
    }
    case 'file': {
      const path = typeof node.data.path === 'string' ? node.data.path : '';
      const fileContent =
        typeof node.data.fileContent === 'string'
          ? node.data.fileContent
          : typeof node.data.content === 'string'
            ? node.data.content
            : '';
      const prefix = path ? `Path: ${path}\n\n` : '';
      return truncateContextText(`${prefix}${fileContent}`, defaultTextLength);
    }
    case 'status':
      if (typeof node.data.workItemId === 'string') {
        return truncateContextText(
          `Read-only live task: ${node.data.workItemId}\n${node.data.liveWorkAvailable === false ? 'Task unavailable' : textFields(node.data, ['title', 'workState', 'detail', 'liveWorkSource'])}`,
          defaultTextLength,
        );
      }
      return truncateContextText(
        `Status: ${textFields(node.data, ['workState']) || textFields(node.data, ['phase']) || textFields(node.data, ['content']) || textFields(node.data, ['status']) || 'unknown'}\n${textFields(node.data, ['detail', 'message', 'activeTool'])}${typeof node.data.progress === 'number' ? `\nProgress: ${node.data.progress}%` : ''}`,
        defaultTextLength,
      );
    case 'context':
      return truncateContextText(
        `Context:\n${textFields(node.data, ['content', 'path'])}\n${Array.isArray(node.data.cards) ? node.data.cards.map((card) => textFields(record(card), ['title', 'label', 'summary', 'path', 'state'])).join('\n') : ''}`,
        defaultTextLength,
      );
    case 'ledger': {
      const { title: _title, __type: _type, strictSize: _size, arrangeLocked: _locked, ...entries } = node.data;
      return truncateContextText(`Ledger:\n${describeValues(entries)}`, defaultTextLength);
    }
    case 'trace':
      return truncateContextText(
        `Tool trace:\n${textFields(node.data, ['toolName', 'status', 'resultSummary', 'content', 'error'])}`,
        defaultTextLength,
      );
    case 'diff':
    case 'mermaid':
      return truncateContextText(
        `${node.type === 'diff' ? 'Diff' : 'Mermaid diagram source'}:\n${textFields(node.data, ['content'])}`,
        defaultTextLength,
      );
    case 'image':
      return truncateContextText(
        textFields(node.data, ['alt', 'caption', 'description']) ||
          'No image description available; inspect the image.',
        defaultTextLength,
      );
    case 'group':
      return truncateContextText(
        `Group: ${textFields(node.data, ['title']) || 'Untitled'}. ${Array.isArray(node.data.children) ? node.data.children.length : 0} cards.`,
        defaultTextLength,
      );
  }
}

export function serializeNodeForAgentContext(
  node: CanvasNodeState,
  options: AgentContextOptions = {},
): AgentContextNode {
  const metadata = metadataForNode(node);
  return {
    id: node.id,
    type: node.type,
    kind: getCanvasNodeKind(node),
    title: typeof node.data.title === 'string' ? node.data.title : null,
    content: summarizeNodeForAgentContext(node, options) || null,
    linksComplete: false,
    ...(metadata ? { metadata } : {}),
    ...(options.includePosition ? { position: node.position } : {}),
  };
}

export function buildAgentContextPreamble(nodes: CanvasNodeState[], options: AgentContextOptions = {}): string {
  const sections = nodes
    .map((node) => {
      const title = typeof node.data.title === 'string' && node.data.title ? node.data.title : node.id;
      const content = summarizeNodeForAgentContext(node, options);
      if (!content) return '';
      const kind = getCanvasNodeKind(node);
      const typeLabel = kind === node.type ? node.type : `${node.type}/${kind}`;
      return `[Context from "${title}" (${typeLabel})]\n${content}\n`;
    })
    .filter((section) => section.length > 0);

  return sections.length > 0 ? `${sections.join('\n')}\n` : '';
}
