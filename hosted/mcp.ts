import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { canvasState } from '../src/server/canvas-state.js';
import { executeOperation, getOperation } from '../src/server/operations/index.js';
import { commentInput, type SharedBoard } from './shared-board.js';

/** Stateless Streamable HTTP. The authenticated writer, never tool arguments, supplies attribution. */
export async function hostedMcp(req: Request, writer: string, guest?: SharedBoard) {
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  const server = new McpServer({ name: 'pmx-canvas-box', version: '1' });
  const invoke = (name: string, input: Record<string, unknown> = {}) =>
    executeOperation(name, { ...input, agentId: writer }, { source: 'mcp', signal: req.signal });
  const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
  if (guest) {
    server.registerResource('My brief', 'canvas://pinned-context', { mimeType: 'application/json' }, async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(guest.brief()) }],
    }));
    server.registerTool(
      'canvas_get_layout',
      { description: 'Read the shared board and its comments.', inputSchema: {} },
      async () => text(guest.snapshot()),
    );
    if (guest.requireBoard() === 'comment')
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
    const requestedImports = () =>
      canvasState.activeBoardId
        ? canvasState.listDocumentImports(canvasState.activeBoardId).filter((job) => job.status === 'requested')
        : [];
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
      async () => text({ boardId: canvasState.activeBoardId, layout: await invoke('layout.get') }),
    );
    server.registerTool(
      'canvas_add_node',
      {
        description: 'Add a Markdown card to the open board.',
        inputSchema: { expectedBoardId: board, title: z.string(), content: z.string() },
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
          expectedContentRevision: z.number().int().optional(),
        },
      },
      async (input) => {
        requireBoard(input.expectedBoardId);
        if (canvasState.getNode(input.id)?.type !== 'markdown')
          throw new Error('Only Markdown cards can be edited here.');
        return text(await invoke('node.update', input));
      },
    );
    server.registerTool(
      'canvas_list_imports',
      { description: 'List requested imports on the open board.', inputSchema: {} },
      async () => text(requestedImports().map(({ id, boardId, attachmentId }) => ({ id, boardId, attachmentId }))),
    );
    for (const action of ['submit', 'unavailable']) {
      const op = getOperation(`import.${action}`);
      server.registerTool(
        op.mcp!.toolName,
        { description: op.mcp!.description, inputSchema: z.strictObject(op.inputShape) },
        async (input) => {
          if (!requestedImports().some((job) => job.id === input.id))
            throw new Error('Import not requested on the open board.');
          return text(await invoke(op.name, input));
        },
      );
    }
    server.registerTool(
      'canvas_read_attachment',
      {
        description:
          'After the owner requests import, read uploaded bytes by card ID in 256 KiB base64 chunks. Continue at nextOffset until null.',
        inputSchema: { id: z.string(), offset: z.number().int().nonnegative().default(0) },
      },
      async ({ id, offset }) => {
        const attachment = canvasState.getNode(id)?.data.attachmentId;
        if (!requestedImports().some((job) => job.attachmentId === attachment))
          throw new Error('Ask the owner to request import for this file first.');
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
