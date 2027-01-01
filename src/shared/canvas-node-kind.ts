export interface CanvasNodeKindInput {
  type: string;
  data: Record<string, unknown>;
}

export const localCardTypes = new Set([
  'markdown',
  'mermaid',
  'diff',
  'status',
  'group',
  'html',
  'image',
  'graph',
  'json-render',
]);
export const embeddedRaster = /^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/]+=*$/i;

/** Local sharing excludes workspace sources, references and hydrated task mirrors. */
export function isLocalSharedCard({ type, data }: CanvasNodeKindInput): boolean {
  return (
    localCardTypes.has(type) &&
    !data.path &&
    !data.filePath &&
    !data.attachmentId &&
    !(data.source && typeof data.source === 'object' && 'attachmentId' in data.source) &&
    !data.workOverview &&
    !data.workboard &&
    (type !== 'image' || embeddedRaster.test(String(data.src))) &&
    (type !== 'markdown' || !/\[\[|\\\[/.test(String(data.content))) &&
    !(type === 'status' && (data.workItemId || data.workItemBoardId || data.liveWorkSource))
  );
}

/** Hide imported groups (their titles can be filenames) and all siblings in those groups. */
export function localSharedCards<T extends CanvasNodeKindInput & { id: string }>(nodes: T[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    if (isLocalSharedCard(node)) continue;
    byId.delete(node.id);
    let parent = node.data.parentGroup;
    while (typeof parent === 'string' && byId.has(parent)) {
      const group = byId.get(parent)!;
      byId.delete(parent);
      parent = group.data.parentGroup;
    }
  }
  for (const node of byId.values()) {
    const seen = new Set<string>();
    let parent = node.data.parentGroup;
    while (typeof parent === 'string') {
      if (!byId.has(parent) || seen.has(parent)) {
        byId.delete(node.id);
        break;
      }
      seen.add(parent);
      parent = byId.get(parent)!.data.parentGroup;
    }
  }
  return byId;
}

/** Authored fields only. Each host must still authorize the card, references and attachment bytes. */
export const displayFields = {
  markdown: ['content', 'display'],
  group: [],
  board: [],
  file: ['fileContent', 'content'],
  html: ['html', 'content'],
  mermaid: ['content', 'fit'],
  graph: ['spec'],
  'json-render': ['spec', 'workOverview', 'workboard'],
  'mcp-app': ['content'],
  webpage: [
    'description',
    'excerpt',
    'url',
    'content',
    'status',
    'pageTitle',
    'frameBlocked',
    'frameBlockedReason',
    'fetchedAt',
    'statusCode',
    'error',
  ],
  image: ['alt', 'caption'],
  prompt: ['text', 'content'],
  response: ['content', 'status'],
  diff: ['content'],
  ledger: ['content', 'entries'],
  trace: ['toolName', 'status', 'duration', 'resultSummary', 'content', 'error'],
  status: ['workState', 'phase', 'content', 'status', 'message', 'detail', 'activeTool', 'progress'],
  context: ['currentTokens', 'tokenLimit', 'messagesLength', 'content'],
};

/** Cards people can like and shortlist on a shared board. */
export function isIdeaCard(type: string | undefined): boolean {
  return type !== undefined && ['markdown', 'file', 'image', 'webpage', 'html'].includes(type);
}

export function getCanvasNodeKind(node: CanvasNodeKindInput): string {
  if (node.type !== 'mcp-app') return node.type;

  const data = node.data;
  if (data.viewerType === 'web-artifact') return 'web-artifact';
  if (data.mode === 'ext-app') return 'external-app';
  if (data.hostMode === 'hosted' && typeof data.path === 'string') return 'web-artifact';
  return 'mcp-app';
}
