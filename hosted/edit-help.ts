import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { editorArgs, type editorOps } from './editor.js';

type Edit = (typeof editorOps)[number];
const examples: Partial<Record<Edit, object>> = {
  'node.add': {
    type: 'markdown',
    title: 'Plan',
    content: '- [ ] Review',
    position: { x: 40, y: 80 },
    size: { width: 320, height: 200 },
  },
  'annotation.add': { type: 'text', text: 'Review', points: [{ x: 40, y: 50 }], width: 32 },
  'graph.add': {
    graphType: 'bar',
    data: [
      { day: 'Mon', count: 3 },
      { day: 'Tue', count: 5 },
    ],
    xKey: 'day',
    yKey: 'count',
    height: 220,
    width: 480,
    nodeHeight: 340,
  },
};

// Some registry inputs are optional/unknown until the handler checks them.
// Document those constraints without changing what the editor accepts.
function argsSchema(op: Edit) {
  const { requestId: _, ...fields }: z.ZodRawShape = editorArgs(op).shape;
  const id = z.string().min(1);
  const width = z
    .number()
    .optional()
    .describe('Text font size (1–96, default 24) or freehand stroke width (1–24, default 4).');
  switch (op) {
    case 'annotation.add':
      return z.strictObject({ ...fields, width, id: id.optional() });
    case 'annotation.update':
      return z.strictObject({ ...fields, width });
    case 'graph.add':
      return z.strictObject({
        ...fields,
        data: z.array(z.record(z.string(), z.unknown())),
        nodeHeight: z.number().optional().describe('Node frame height, including space around the chart.'),
      });
    case 'jsonrender.add':
      return z.strictObject({
        ...fields,
        spec: z
          .record(z.string(), z.unknown())
          .describe('JSON-render document with root, elements and optional state.'),
      });
    case 'edge.add':
      return z.strictObject({
        ...fields,
        from: id,
        to: id,
        type: z.enum(['flow', 'depends-on', 'relation', 'references']),
      });
    case 'group.add':
      return z.strictObject({ ...fields, groupId: id, childIds: z.array(id).min(1) });
    case 'group.remove':
      return z.strictObject({ ...fields, groupId: id });
    case 'snapshot.save':
      return z.strictObject({ ...fields, name: z.string().min(1) });
    case 'edge.remove':
    case 'edge.update':
    case 'annotation.remove':
    case 'snapshot.restore':
    case 'snapshot.delete':
    case 'board.update':
      return z.strictObject({ ...fields, id });
    default:
      return z.strictObject(fields);
  }
}

const guidance: Partial<Record<Edit | 'batch', string>> = {
  'node.add':
    'Use markdown with content for checklists, webpage with a public HTTP(S) url, or board with data.boardId for a subboard. Use graph.add or jsonrender.add for charts or JSON-render cards.',
  'node.update': 'Move or resize with canvas.apply-updates instead.',
  'annotation.add':
    'Text needs type text, text and one point. Freehand needs at least two points. Use label for a caption.',
  'annotation.update':
    'Include id and points even when changing only width. Reuse the current points to keep the position.',
  'board.update': 'Use the current board id. Only the owner’s direct connection can change folder or mapPosition.',
  batch:
    'Apply 1–100 edits atomically. Look up each nested operation with canvas_help. Exclude webpage creation. Supply requestId and revisions once outside args. Returns ordered results, beforeRevision and afterRevision.',
};

function revisions(op: Edit | 'batch') {
  const board = 'Pass canvas_get_layout revision as expectedBoardRevision.';
  const target =
    ' For links to other boards, include expectedTargetRevisions keyed by target board ID with each target’s layout revision.';
  if (op === 'node.add')
    return `Only type group requires expectedBoardRevision. Other node.add calls do not check it.${target}`;
  if (op === 'node.update')
    return (
      'For card content pass the card’s contentRevision as expectedContentRevision. Changes to children, collapsed or pinned and edits without expectedContentRevision require expectedBoardRevision from canvas_get_layout.' +
      target
    );
  return board + (op.startsWith('edge.') || op === 'batch' ? target : '');
}

export function registerEditHelp(server: McpServer, singles: readonly Edit[], batchOps: readonly Edit[] = []) {
  const operations = batchOps.length ? [...singles, 'batch' as const] : singles;
  server.registerTool(
    'canvas_help',
    {
      description:
        'List hosted canvas_edit_board operations, or pass op (e.g. graph.add) for its args schema and required revisions. Reads no board data.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: z.strictObject({ op: z.enum(operations).optional() }),
    },
    ({ op }) => {
      const result =
        op === undefined
          ? { operations }
          : {
              tool: 'canvas_edit_board',
              operation: op,
              revisions: revisions(op),
              guidance: guidance[op],
              argsSchema: z.toJSONSchema(
                op === 'batch'
                  ? z.strictObject({
                      operations: z
                        .array(z.strictObject({ operation: z.enum(batchOps), args: z.record(z.string(), z.unknown()) }))
                        .min(1)
                        .max(100),
                    })
                  : argsSchema(op),
                { io: 'input' },
              ),
              exampleArgs:
                op === 'batch' ? { operations: [{ operation: 'node.add', args: examples['node.add'] }] } : examples[op],
            };
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: { result } };
    },
  );
}
