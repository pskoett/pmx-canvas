import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { canvasState } from '../src/server/canvas-state.js';
import { executeOperation, getOperation } from '../src/server/operations/index.js';
import { commentInput, type SharedBoard } from './shared-board.js';
import { editorOps, editOperation } from './editor.js';

/** Stateless Streamable HTTP. The authenticated writer, never tool arguments, supplies attribution. */
export async function hostedMcp(req: Request, writer: string, view: SharedBoard, owner = false) {
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  const server = new McpServer({ name: 'pmx-canvas-box', version: '1' });
  const invoke = (name: string, input: Record<string, unknown> = {}) =>
    executeOperation(name, { ...input, agentId: writer }, { source: 'mcp', signal: req.signal });
  const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
  server.registerResource('Board changes', 'canvas://history', { mimeType: 'application/json' }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(view.history()) }],
  }));
  if (!owner) {
    const guest = view;
    server.registerResource('My brief', 'canvas://pinned-context', { mimeType: 'application/json' }, async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(guest.brief()) }],
    }));
    server.registerTool(
      'canvas_get_layout',
      { description: 'Read the shared board and its comments.', inputSchema: {} },
      async () => text(guest.snapshot()),
    );
    if (guest.requireBoard() !== 'read')
      server.registerTool(
        'canvas_comment',
        {
          description: 'Post to everyone who can read this board. Reuse requestId only to retry the same post.',
          inputSchema: commentInput,
        },
        async (input) => text(guest.comment(input, writer)),
      );
  } else {
    const board = z.string().min(1).describe('Board ID configured in this MCP endpoint URL.');
    const requireBoard = (id: unknown) => {
      if (!id || id !== canvasState.activeBoardId) throw new Error('The write must target the board in the MCP URL.');
    };
    server.registerResource(
      'Pinned context',
      'canvas://pinned-context',
      { mimeType: 'application/json' },
      async (uri) => ({
        contents: [
          { uri: uri.href, mimeType: 'application/json', text: JSON.stringify(await invoke('pinned-context.get')) },
        ],
      }),
    );
    server.registerTool(
      'canvas_get_layout',
      { description: 'Read the open board and its cards.', inputSchema: {} },
      async () =>
        text({
          boardId: canvasState.activeBoardId,
          revision: canvasState.boardStorageRevision,
          layout: await invoke('layout.get'),
        }),
    );
    server.registerTool(
      'canvas_add_node',
      {
        description: 'Add a Markdown card to the open board. Reuse requestId only to retry the same creation.',
        inputSchema: { expectedBoardId: board, title: z.string(), content: z.string(), requestId: z.string().uuid() },
      },
      async (input) => {
        requireBoard(input.expectedBoardId);
        return text(await invoke('node.add', { ...input, type: 'markdown' }));
      },
    );
    server.registerTool(
      'canvas_update_node',
      {
        description: 'Edit a card on the open board.',
        inputSchema: {
          expectedBoardId: board,
          id: z.string(),
          content: z.string(),
          expectedContentRevision: z.number().int().nonnegative(),
          requestId: z.string().uuid(),
        },
      },
      async (input) => {
        requireBoard(input.expectedBoardId);
        const { expectedBoardId: _, ...card } = input;
        return text(view.edit({ ...card, action: 'text' }, writer));
      },
    );
  }
  if (view.requireBoard() === 'edit') {
    server.registerResource('Board snapshots', 'canvas://snapshots', { mimeType: 'application/json' }, async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(canvasState.journalBookmarks(view.historyWindow().floor).map((item) => item.snapshot)),
        },
      ],
    }));
    server.registerTool(
      'canvas_edit_board',
      {
        description:
          'Edit this board. Use the board revision from the layout for structure or geometry, or a content revision for text. Reuse the request ID only to retry the same edit.',
        inputSchema: {
          operation: z.enum(editorOps),
          requestId: z.uuid(),
          expectedBoardRevision: z.number().int().optional(),
          expectedContentRevision: z.number().int().optional(),
          expectedTargetRevisions: z.record(z.string(), z.number().int().nonnegative()).optional(),
          args: z.record(z.string(), z.unknown()),
        },
      },
      async ({ operation, args, ...preconditions }) =>
        text(
          await editOperation(view, canvasState.activeBoardId!, canvasState.boardWriter!.subject, writer, operation, {
            ...args,
            ...preconditions,
          }),
        ),
    );
    const requestedImports = () => (view.requireBoard() === 'edit' ? canvasState.sponsoredImportRequests() : []);
    server.registerTool(
      'canvas_list_imports',
      { description: 'List requested imports on the open board.', inputSchema: {} },
      async () => text(requestedImports()),
    );
    for (const action of ['submit', 'unavailable']) {
      const op = getOperation(`import.${action}`);
      server.registerTool(
        op.mcp!.toolName,
        { description: op.mcp!.description, inputSchema: z.strictObject({ ...op.inputShape, requestId: z.uuid() }) },
        async (input) => {
          return text(await invoke(op.name, { ...input, expectedStatus: 'requested' }));
        },
      );
    }
    server.registerTool(
      'canvas_read_attachment',
      {
        description:
          'After your sponsor requests import, read uploaded bytes by card ID in 256 KiB base64 chunks. Continue at nextOffset until null.',
        inputSchema: { id: z.string(), offset: z.number().int().nonnegative().default(0) },
      },
      async ({ id, offset }) => {
        const attachment = canvasState.getNode(id)?.data.attachmentId;
        if (!requestedImports().some((job) => job.attachmentId === attachment))
          throw new Error('Ask your sponsor to request import for this file first.');
        const bytes = typeof attachment === 'string' ? canvasState.readAttachmentBytes(attachment) : null;
        if (!bytes || offset >= bytes.length) throw new Error('No uploaded bytes at this offset.');
        const end = Math.min(offset + 256 * 1024, bytes.length);
        return text({
          base64: Buffer.from(bytes.subarray(offset, end)).toString('base64'),
          size: bytes.length,
          nextOffset: end < bytes.length ? end : null,
        });
      },
    );
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(req);
  } finally {
    await server.close();
  }
}
