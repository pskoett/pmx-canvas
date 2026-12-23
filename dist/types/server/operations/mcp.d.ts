import type { McpServer } from '@modelcontextprotocol/server';
import { type OperationInvoker } from './invoker.js';
import { type OperationMcpToolHost } from './types.js';
import { type ContextReadInput } from '../context-reads.js';
import { type CompositeToolDefinition } from './composites.js';
export interface OperationToolHost extends OperationMcpToolHost {
    invoker(): OperationInvoker;
    prepareContextRead(board?: string): Promise<{
        boardId: string | null;
        pinnedNodeIds: string[];
    }>;
    recordContextRead(read: ContextReadInput): Promise<void>;
}
/** One agent-message session per MCP server (see `OperationMcpTool.session`). */
export interface MessageSessionHost {
    token(invoker: OperationInvoker, threadKey: string, targetBoardId: string | undefined): Promise<string>;
    reset(threadKey: string): void;
}
export declare function registerOperationTools(server: McpServer, getHost: () => Promise<OperationToolHost>, messages: MessageSessionHost): void;
/** Registry metadata only: never boots a canvas or records a content read. */
export declare function registerOperationHelpTool(server: McpServer): void;
/**
 * Register composite (action-discriminated) MCP tools (plan-006). Each action
 * dispatches to a registered operation, reusing that op's `mcp.buildInput` and
 * `mcp.formatResult` so the composite action is byte-identical to the standalone
 * tool it folds. Defaults to `compositeToolDefinitions`.
 */
export declare function registerCompositeTools(server: McpServer, getHost: () => Promise<OperationToolHost>, definitions?: CompositeToolDefinition[]): void;
