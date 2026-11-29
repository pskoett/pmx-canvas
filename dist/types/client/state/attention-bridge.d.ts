import { type SseMessage } from '../../shared/semantic-attention.js';
import { type AttentionTone } from './attention-store';
/** Show a transient toast from arbitrary client code (e.g. AX action feedback). */
export declare function showToast(tone: AttentionTone, title: string, detail?: string, nodeIds?: string[]): void;
export declare function resetAttentionBridge(): void;
/**
 * A new event connection replaces stream-derived attention, but keeps this client's own feedback:
 * a refusal raised just before a reconnect attempt ("Reconnect before saving") must stay readable.
 */
export declare function resetAttentionStream(): void;
export declare function syncAttentionFromSse(message: SseMessage): void;
