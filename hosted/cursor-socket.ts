import { createHash } from 'node:crypto';
import { z } from 'zod';
import { canvasState } from '../src/server/canvas-state.js';
import { humanPresence, HUMAN_PRESENCE_SHAPE } from '../src/server/human-presence.js';
import type { BoxSocket } from '../src/server/server.js';
import { isWorkbenchToken } from '../src/server/workbench-auth.js';
import { notifyPresence, watchPresence, type SharedBoard } from './shared-board.js';

export function presenceClient(principal: string, tab: string) {
  return createHash('sha256')
    .update(JSON.stringify([principal, tab]))
    .digest('hex');
}

const move = z.strictObject({ cursor: HUMAN_PRESENCE_SHAPE.cursor.unwrap() });

/** A socket can move just one tab. Grabs, names and board edits stay on authenticated HTTP. */
export function cursorSocket(
  board: string,
  view: SharedBoard,
  expires: number,
  clientId: string,
  currentName: () => string,
  stillAllowed: (() => boolean) | undefined,
): BoxSocket {
  let unsubscribe: (() => void) | undefined;
  let timer: ReturnType<typeof setInterval>;
  const close = () => {
    clearInterval(timer);
    unsubscribe?.();
  };
  // The view retains the grant epoch from the handshake. Check it on BOTH sides of every fan-out.
  function allowed(ws: Bun.ServerWebSocket<BoxSocket>) {
    try {
      if (Date.now() < expires && view.requireBoard() === 'edit') return true;
    } catch {
      // A deleted board or replaced grant invalidates this connection permanently.
    }
    close();
    ws.close(1008);
    return false;
  }
  return {
    close,
    message(ws, text) {
      if (!allowed(ws)) return;
      if (!unsubscribe) {
        if (!isWorkbenchToken(text)) return ws.close(1008);
        const snapshot = () => {
          if (!allowed(ws)) return;
          const { humans } = canvasState.withBoard(board, () => humanPresence.snapshot(Date.now(), board));
          ws.send(JSON.stringify({ clientId, humans: humans.filter((h) => h.clientId !== clientId) }));
        };
        unsubscribe = watchPresence(board, (event) => {
          if ((event as CustomEvent<string>).detail !== clientId) snapshot();
        });
        timer = setInterval(snapshot, 3000);
        snapshot();
        return;
      }
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return ws.close(1007);
      }
      const input = move.safeParse(body);
      if (!input.success) return ws.close(1008);
      canvasState.withBoard(board, () =>
        humanPresence.set({ clientId, name: currentName(), cursor: input.data.cursor }, Date.now(), stillAllowed),
      );
      notifyPresence(board, clientId);
    },
  };
}
