import { memoryKey, type MemoryGraph, type MemoryGraphNode, type MemoryTarget } from '../../shared/memory-graph.js';
import { relationDefinition } from '../../shared/relations.js';
import type { BoardSummary } from '../state/boards-store';

/** Project the same facts into Map tiles, without rewriting either endpoint of the evidence. */
export function mapScene(graph: MemoryGraph | null, scope: MemoryGraphNode | undefined, boards: BoardSummary[]) {
  const all = graph?.nodes ?? [];
  const edges = (graph?.edges ?? []).filter(
    (e) =>
      e.kind !== 'member' &&
      (!scope ||
        (scope.kind === 'board'
          ? e.source.boardId === scope.boardId || e.target.boardId === scope.boardId
          : e.from === scope.key || e.to === scope.key)),
  );
  const groups = new Map<string, string>();
  const aliases = new Map<string, string>();
  if (scope?.kind === 'board') {
    for (const e of edges) {
      if (e.source.boardId !== scope.boardId) groups.set(memoryKey({ boardId: e.source.boardId }), 'Connected boards');
      if (e.target.boardId !== scope.boardId) groups.set(memoryKey({ boardId: e.target.boardId }), 'Connected boards');
      if (e.kind === 'portal' && !e.missing && e.source.boardId === scope.boardId && e.target.boardId !== scope.boardId)
        aliases.set(e.from, e.to);
    }
    for (const n of all)
      if (n.kind === 'card' && n.boardId === scope.boardId && !aliases.has(n.key)) groups.set(n.key, 'Cards');
  } else if (scope) {
    for (const e of edges) {
      const out = e.from === scope.key,
        other = out ? e.to : e.from;
      const direction =
        e.kind === 'card' &&
        !relationDefinition(
          { kind: e.relationKind, type: e.type },
          boards.find((b) => b.id === e.source.boardId)?.relationVocabulary,
        ).directed
          ? 'Related'
          : out
            ? 'Outgoing'
            : 'Incoming';
      groups.set(other, groups.has(other) && groups.get(other) !== direction ? 'Related' : direction);
    }
    groups.set(scope.key, 'Focus');
  }
  const keyFor = (t: MemoryTarget) => {
    const k = memoryKey(t);
    if (!scope || (scope.kind === 'board' && t.boardId !== scope.boardId)) return memoryKey({ boardId: t.boardId });
    return aliases.get(k) ?? k;
  };
  const nodes = all
    .filter((n) => (scope ? groups.has(n.key) : n.kind === 'board'))
    .map((n) => {
      const board = n.kind === 'board' ? boards.find((b) => b.id === n.boardId) : undefined;
      return {
        ...n,
        ...(board && { title: board.name, nodeCount: board.nodeCount, inContext: !!board.pin }),
        folder: scope ? groups.get(n.key)! : (board?.folder ?? n.folder),
        position: scope ? undefined : (board?.mapPosition ?? n.position),
      };
    });
  return { nodes, edges, keyFor };
}
