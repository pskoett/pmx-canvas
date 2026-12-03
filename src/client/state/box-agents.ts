import { computed, signal } from '@preact/signals';
import type { BoardCursor } from '../../shared/agent-presence';
import { boxBoard } from './workbench-transport';

/** A Box composer target: an agent this person started that has connected. */
export interface BoxAgent {
  value: string;
  label: string;
  attached: boolean;
  steerable: boolean;
  pendingSteers: number;
  polling: boolean;
}

/** On a Box the composer may steer only its sender's own agents, so its roster is theirs, not presence. */
export const myBoxAgents = signal<BoxAgent[]>([]);

export const boardCursors = signal<BoardCursor[]>([]);
export const boardFocus = computed(() => {
  const labels = new Map<string, string>();
  for (const { focusNodeId, provider, action } of boardCursors.value) {
    if (!focusNodeId) continue;
    const prior = labels.get(focusNodeId);
    labels.set(focusNodeId, `${prior ? `${prior}, ` : ''}${provider} · ${action}`);
  }
  return labels;
});

export function watchBoardCursors(board: string) {
  const controller = new AbortController();
  const params = new URLSearchParams({ board });
  let timer: ReturnType<typeof setTimeout>;
  const poll = async () => {
    let retry = 0;
    try {
      const res = await fetch(`/agent/presence?${params}`, { signal: controller.signal });
      if (!res.ok) throw Error(`Presence unavailable (${res.status})`);
      const { version, cursors }: { version: string; cursors: BoardCursor[] } = await res.json();
      if (controller.signal.aborted || board !== boxBoard()) return;
      boardCursors.value = cursors;
      params.set('since', version);
    } catch {
      if (!controller.signal.aborted) boardCursors.value = [];
      retry = 1600;
    }
    if (!controller.signal.aborted) timer = setTimeout(poll, retry);
  };
  void poll();
  return () => {
    controller.abort();
    clearTimeout(timer);
    boardCursors.value = [];
  };
}

export function watchMyBoxAgents(): () => void {
  if (document.documentElement.hasAttribute('data-task-sessions')) {
    const roster = (event: Event) => {
      const { board, agents } = (event as CustomEvent<{ board: string; agents: BoxAgent[] }>).detail;
      myBoxAgents.value = board === boxBoard() ? agents : [];
    };
    window.addEventListener('pmx-personal-agents', roster);
    return () => {
      window.removeEventListener('pmx-personal-agents', roster);
      myBoxAgents.value = [];
    };
  }
  let stopped = false;
  const load = async () => {
    const board = boxBoard();
    if (!board) return;
    try {
      const response = await fetch(`/agent/launches?${new URLSearchParams({ board })}`);
      if (!response.ok || stopped) return;
      const { launches } = (await response.json()) as {
        launches: Array<{ writer: string; status: string; mine: boolean }>;
      };
      myBoxAgents.value = launches
        .filter((launch) => launch.mine && launch.status === 'connected')
        .map((launch) => ({
          value: launch.writer,
          label: `Your agent ${launch.writer}`,
          attached: false,
          steerable: true,
          pendingSteers: 0,
          polling: false,
        }));
    } catch {
      // Offline: keep the last roster; the next poll retries.
    }
  };
  void load();
  const timer = setInterval(load, 10_000);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
