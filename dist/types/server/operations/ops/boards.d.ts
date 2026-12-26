/**
 * Many boards (plan 012): board.list / board.get / board.create /
 * board.update / board.open / board.delete, plus board.pin / board.unpin
 * (vision move 0a: the working set across boards).
 *
 * Agents can explicitly open boards as well as list, read and create them.
 * The workbench confirms deletion in-page; Library agents confirm the named board.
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
export declare function readTargetBoard(boardId?: unknown, includeBlobs?: boolean | 'summary'): {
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
        "rename-board": "rename-board";
        "copy-board": "copy-board";
        "place-board": "place-board";
        "delete-board": "delete-board";
        "move-board": "move-board";
        "pin-board": "pin-board";
        "unpin-board": "unpin-board";
    }>;
    path: z.ZodOptional<z.ZodString>;
    destination: z.ZodOptional<z.ZodString>;
    boardId: z.ZodOptional<z.ZodString>;
    name: z.ZodOptional<z.ZodString>;
    requestId: z.ZodOptional<z.ZodUUID>;
    nodeIds: z.ZodOptional<z.ZodArray<z.ZodString>>;
    includeStructure: z.ZodOptional<z.ZodBoolean>;
    includeReadme: z.ZodOptional<z.ZodBoolean>;
    mapPosition: z.ZodOptional<z.ZodNullable<z.ZodObject<{
        x: z.ZodNumber;
        y: z.ZodNumber;
    }, z.core.$strip>>>;
    confirmName: z.ZodOptional<z.ZodString>;
}, z.core.$strip>;
export declare const deletionInstructions = "Before deleting a board, show its current name and ID, ask the human to confirm permanent deletion, and wait for their reply. Only then call delete-board with boardId and confirmName matching its current name.";
export declare const libraryDescription: string;
export declare const boardOperations: Operation[];
