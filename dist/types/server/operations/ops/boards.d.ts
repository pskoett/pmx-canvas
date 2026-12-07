/**
 * Many boards (plan 012): board.list / board.get / board.create /
 * board.update / board.open / board.delete, plus board.pin / board.unpin
 * (vision move 0a: the working set across boards).
 *
 * Agents can explicitly open boards as well as list, read and create them.
 * Deletion requires the human (HUMAN_ONLY_OPS in registry.ts).
 * Every change broadcasts `boards-changed` with the full list.
 *
 * Route-order note: board.open (POST /api/canvas/boards/open) is registered
 * before any `/api/canvas/boards/:id` POST route so ':id' cannot swallow it.
 *
 * This module must never import server.ts or index.ts.
 */
import { z } from 'zod';
import { type CanvasLayout } from '../../canvas-state.js';
import { type Operation } from '../types.js';
export declare function boardsPayload(reloaded?: boolean, scopedViewer?: boolean): Record<string, unknown>;
/** Read a board without opening it. Omitted board preserves the active-board contract. */
export declare function readTargetBoard(boardId?: unknown, includeBlobs?: boolean): {
    boardId: string | null;
    layout: CanvasLayout;
    pinnedNodeIds: Set<string>;
};
export declare const libraryInput: z.ZodObject<{
    operation: z.ZodEnum<{
        list: "list";
        "create-folder": "create-folder";
        "rename-folder": "rename-folder";
        "delete-folder": "delete-folder";
        "move-board": "move-board";
        "pin-board": "pin-board";
        "unpin-board": "unpin-board";
    }>;
    path: z.ZodOptional<z.ZodString>;
    destination: z.ZodOptional<z.ZodString>;
    boardId: z.ZodOptional<z.ZodString>;
}, z.core.$strip>;
export declare const libraryDescription = "Manage Library folders and board placement without opening a board. List folders and boards, create a folder by path, rename its whole subtree with path and destination, or delete an empty folder. Move a board with boardId and path (empty string for Unfiled), or pin/unpin it by boardId.";
export declare const boardOperations: Operation[];
