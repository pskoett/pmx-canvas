import type { BoxSocket } from '../src/server/server.js';
import type { SharedBoard } from './shared-board.js';

/** One entry per open browser connection. Subjects stay server-side; labels need not be unique. */
export function boardViewers() {
  const boards = new Map<string, Set<{ subject: string; label: string }>>();
  return (board: string, view: SharedBoard, expires: number, subject: string, currentName: () => string): BoxSocket => {
    const tab = { subject, label: '' };
    let timer: ReturnType<typeof setInterval> | undefined;
    return {
      message(ws, text) {
        if (timer || text !== 'here') return ws.close(1008);
        const tabs = boards.get(board) ?? new Set<typeof tab>();
        boards.set(board, tabs);
        tabs.add(tab);
        let previous: string;
        const refresh = () => {
          if (Date.now() >= expires) return ws.close(1008);
          try {
            view.requireBoard();
            tab.label = currentName();
          } catch {
            return ws.close(1008);
          }
          const people = new Map<string, string>();
          for (const peer of tabs) if (peer.subject !== subject) people.set(peer.subject, peer.label);
          const snapshot = JSON.stringify([...people.values()]);
          if (snapshot !== previous) ws.send(snapshot);
          else ws.ping();
          previous = snapshot;
        };
        timer = setInterval(refresh, 2000);
        refresh();
      },
      close() {
        clearInterval(timer);
        const tabs = boards.get(board);
        if (tabs?.delete(tab) && !tabs.size) boards.delete(board);
      },
    };
  };
}
