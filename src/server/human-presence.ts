import { z } from 'zod';
import {
  HUMAN_GRAB_TTL_MS,
  HUMAN_NAME_MAX_LENGTH,
  HUMAN_PRESENCE_TTL_MS,
  type HumanPresence,
  type HumanPresenceSnapshot,
  MAX_HUMANS,
} from '../shared/human-presence.js';
import { OperationError } from './operations/types.js';
import { canvasState } from './canvas-state.js';

/**
 * Registry of open workbench tabs (rail-chrome-v2 phase 8). Fed by the
 * browser's own `human.presence.set` heartbeats; broadcast as one coalesced
 * `human-presence` SSE frame on every change including expiry, so clients
 * never run their own expiry timers. `lockedNodes()` is the edit lock the
 * operation registry consults for agent writes (user wins).
 */
export const HUMAN_PRESENCE_SHAPE = {
  clientId: z.string().min(1).max(64),
  name: z.string().min(1).max(HUMAN_NAME_MAX_LENGTH).optional(),
  cursor: z.object({ x: z.number().finite(), y: z.number().finite() }).nullable().optional(),
  grabbingNodeId: z.string().max(200).nullable().optional(),
  /** Explicit leave (tab closing): drop the presence now. */
  left: z.boolean().optional(),
};
const presenceSchema = z.object(HUMAN_PRESENCE_SHAPE);

interface Stored extends HumanPresence {
  boardId: string | null;
  lastSeenMs: number;
  grabSinceMs: number | null;
  stillAllowed?: () => boolean;
}

type Emitter = (event: string, payload: Record<string, unknown>) => void;

export class HumanPresenceRegistry {
  private readonly humans = new Map<string, Stored>();
  private emit: Emitter = () => {};
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private cancelEmit: (() => void) | null = null;

  setEmitter(emitter: Emitter | null): void {
    this.emit = emitter ?? (() => {});
  }

  set(raw: unknown, now = Date.now(), stillAllowed?: () => boolean): HumanPresence | null {
    const parsed = presenceSchema.safeParse(raw);
    if (!parsed.success) {
      throw new OperationError(
        `Invalid human presence: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
      );
    }
    const input = parsed.data;
    if (input.left) {
      if (this.humans.delete(input.clientId)) this.scheduleEmit();
      this.maybeStopSweeper();
      return null;
    }
    const existing = this.humans.get(input.clientId);
    const stored: Stored = existing ?? {
      boardId: canvasState.activeBoardId,
      clientId: input.clientId,
      name: input.name ?? 'Human',
      cursor: null,
      grabbingNodeId: null,
      lastSeenAt: new Date(now).toISOString(),
      lastSeenMs: now,
      grabSinceMs: null,
    };
    if (stored.boardId !== canvasState.activeBoardId) {
      stored.boardId = canvasState.activeBoardId;
      stored.grabbingNodeId = null;
      stored.grabSinceMs = null;
    }
    stored.lastSeenMs = now;
    stored.lastSeenAt = new Date(now).toISOString();
    stored.stillAllowed = stillAllowed;
    if (input.name) stored.name = input.name;
    if (input.cursor !== undefined) stored.cursor = input.cursor;
    if (input.grabbingNodeId !== undefined) {
      if (input.grabbingNodeId !== stored.grabbingNodeId) stored.grabSinceMs = input.grabbingNodeId ? now : null;
      else if (input.grabbingNodeId) stored.grabSinceMs = now; // renewed
      stored.grabbingNodeId = input.grabbingNodeId;
    }
    this.humans.set(input.clientId, stored);
    while (this.humans.size > MAX_HUMANS) {
      const oldest = [...this.humans.values()].sort((a, b) => a.lastSeenMs - b.lastSeenMs)[0];
      if (!oldest) break;
      this.humans.delete(oldest.clientId);
    }
    this.ensureSweeper();
    this.scheduleEmit();
    return this.publicView(stored);
  }

  snapshot(now = Date.now(), board?: string): HumanPresenceSnapshot {
    this.sweep(now, 'snapshot');
    return {
      humans: [...this.humans.values()]
        .filter((stored) => board === undefined || stored.boardId === board)
        .map((stored) => this.publicView(stored)),
    };
  }

  /** Nodes a human is holding right now → that human's name. The edit lock. */
  lockedNodes(now = Date.now(), boardId = canvasState.activeBoardId): Map<string, string> {
    const locked = new Map<string, string>();
    for (const human of this.humans.values()) {
      if (human.boardId !== boardId) continue;
      if (human.grabbingNodeId && human.grabSinceMs !== null && now - human.grabSinceMs <= HUMAN_GRAB_TTL_MS) {
        locked.set(human.grabbingNodeId, human.name);
      }
    }
    return locked;
  }

  reset(): void {
    this.humans.clear();
    this.cancelEmit?.();
    this.maybeStopSweeper();
  }

  private publicView(stored: Stored): HumanPresence {
    const { lastSeenMs: _lastSeenMs, grabSinceMs, boardId, stillAllowed: _stillAllowed, ...human } = stored;
    // An expired grab reads as released even before the sweep drops it.
    const grabbing =
      boardId === canvasState.activeBoardId &&
      human.grabbingNodeId &&
      grabSinceMs !== null &&
      Date.now() - grabSinceMs <= HUMAN_GRAB_TTL_MS
        ? human.grabbingNodeId
        : null;
    return { ...human, cursor: boardId === canvasState.activeBoardId ? human.cursor : null, grabbingNodeId: grabbing };
  }

  private sweep(now: number, source: 'timer' | 'snapshot'): void {
    let changed = false;
    for (const [key, human] of this.humans) {
      // Recheck hosted grants on the one-second sweep, not on every cursor frame.
      if (human.lastSeenMs + HUMAN_PRESENCE_TTL_MS <= now || (source === 'timer' && human.stillAllowed?.() === false)) {
        this.humans.delete(key);
        changed = true;
      } else if (human.grabbingNodeId && human.grabSinceMs !== null && now - human.grabSinceMs > HUMAN_GRAB_TTL_MS) {
        human.grabbingNodeId = null;
        human.grabSinceMs = null;
        changed = true;
      }
    }
    if (changed && source === 'timer') this.scheduleEmit();
    this.maybeStopSweeper();
  }

  private scheduleEmit(): void {
    if (this.cancelEmit) return;
    // Keep live visits scoped, but never emit from a disposed board's async context.
    const timer = setTimeout(() => {
      unsubscribe();
      this.cancelEmit = null;
      this.emit('human-presence', this.snapshot() as unknown as Record<string, unknown>);
    }, 16);
    this.cancelEmit = () => {
      clearTimeout(timer);
      unsubscribe();
      this.cancelEmit = null;
    };
    const unsubscribe = canvasState.onBoardDispose(this.cancelEmit);
  }

  private ensureSweeper(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => canvasState.withVisibleBoard(() => this.sweep(Date.now(), 'timer')), 1000);
  }

  private maybeStopSweeper(): void {
    if (this.humans.size === 0 && this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }
}

export const humanPresence = new HumanPresenceRegistry();
