import type { DocumentImport } from '../../server/document-import';
import type { CanvasNodeState } from '../types';
export type AttachmentKind = 'model' | 'video' | 'audio' | 'document' | 'other';
export declare function fileExtension(name: unknown): string;
/** What a file card holds, or null for a card without an attached original. */
export declare function attachmentKind(node: CanvasNodeState): AttachmentKind | null;
/** The icon key: media and models have their own, every other card its type's. */
export declare function nodeIconKey(node: CanvasNodeState): string;
export declare const attachmentPath: (id: unknown) => string;
export declare function downloadAttachment(node: CanvasNodeState): Promise<void>;
export declare function readImport(attachmentId: string, boardId: string | null): Promise<DocumentImport | null>;
export declare const canRequestImport: (job: DocumentImport) => boolean;
export declare function changeImport(job: DocumentImport, action: 'request' | 'cancel' | 'commit', requestId: string): Promise<DocumentImport | null>;
/** The card menu's import request. The card itself then shows its progress. */
export declare function askAgentToImport(node: CanvasNodeState): Promise<void>;
