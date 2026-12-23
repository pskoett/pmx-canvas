/**
 * PMX Canvas MCP Server
 *
 * Exposes the canvas as an MCP tool server so any MCP-capable agent
 * (Claude Code, Codex, Cursor, Windsurf, pi, etc.) can control the
 * canvas with zero configuration beyond adding the server to their config.
 *
 * Auto-starts the HTTP server and opens the browser on first tool call.
 *
 * Usage in agent MCP config:
 * ```json
 * {
 *   "mcpServers": {
 *     "canvas": {
 *       "command": "bunx",
 *       "args": ["pmx-canvas", "--mcp"]
 *     }
 *   }
 * }
 * ```
 */
import { McpServer } from '@modelcontextprotocol/server';
import { McpMessageSession } from './message-session.js';
export declare function createMcpServer(era: 'legacy' | 'modern', messages?: McpMessageSession): Promise<McpServer>;
export declare function startMcpServer(): Promise<void>;
