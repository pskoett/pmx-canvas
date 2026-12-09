import { memoryKey, type MemoryGraph, type MemoryGraphNode, type MemoryTarget } from '../../src/shared/memory-graph.js';

/** Synthetic /api/canvas/memory-graph?projection=full response. Only the topic names,
 * hub page titles and headline totals mirror the reported wiki. No private page data.
 * `bun tests/fixtures/wiki-library.ts` emits JSON suitable for a browser route fixture. */
export function wikiLibrary(): MemoryGraph {
  const topics = [
    ['tech-enabling', 32],
    ['social', 35],
    ['context-engineering', 28],
    ['archived', 20],
    ['dx-data', 15],
    ['development-platform', 18],
    ['context', 10],
    ['assets', 8],
    ['pm-methods', 9],
    ['tv2-organization', 8],
    ['maintenance', 6],
    ['web-references', 6],
  ] as const;
  const graph: MemoryGraph = { nodes: [], edges: [], unresolvedLinks: [], focus: null, depth: 2 };
  const add = (target: MemoryTarget, title: string, folder: string | null, type?: string): MemoryGraphNode => {
    const node: MemoryGraphNode = {
      ...target,
      key: memoryKey(target),
      title,
      folder,
      kind: type ? 'card' : 'board',
      ...(type ? { type } : { nodeCount: 0 }),
      summary: '',
      inContext: false,
      summaryOnly: true,
    };
    graph.nodes.push(node);
    return node;
  };
  const edge = (kind: MemoryGraph['edges'][number]['kind'], a: MemoryGraphNode, b: MemoryGraphNode) => {
    const target = (n: MemoryGraphNode): MemoryTarget => ({
      boardId: n.boardId,
      ...(n.cardId ? { cardId: n.cardId } : {}),
    });
    graph.edges.push({
      kind,
      id: `${kind}:${a.key}:${b.key}`,
      from: a.key,
      to: b.key,
      source: target(a),
      target: target(b),
      missing: false,
      ...(kind === 'card' ? { type: 'relation', relationKind: 'cites' } : {}),
    });
  };
  const card = (board: MemoryGraphNode, cardId: string, title: string, type = 'markdown') => {
    const n = add({ boardId: board.boardId, cardId }, title, board.folder, type);
    board.nodeCount!++;
    edge('member', board, n);
    return n;
  };
  const root = add({ boardId: 'Wiki' }, 'Wiki', 'Wiki');
  const hub = ['Index', 'Wiki System', 'Tasks', 'Knowledge Log'].map((title, i) => card(root, `p${i}`, title));
  const pages = topics.map(([name, count]) => {
    const board = add({ boardId: name }, name, `Wiki/${name}`);
    edge('portal', card(root, `portal-${name}`, name, 'board'), board);
    return Array.from({ length: count }, (_, i) =>
      card(board, `p${i}`, `${name} note ${String(i + 1).padStart(2, '0')}`),
    );
  });
  for (let i = 1; i <= 5; i++) add({ boardId: `loose-${i}` }, `Notebook ${i}`, null);
  // 484 internal facts: 235 card relations, with the remaining 249 modeled as
  // same-board wiki references. The real breakdown of that remainder is unknown.
  for (const [kind, total, offset] of [
    ['card', 235, 1],
    ['wiki', 249, 3],
  ] as const) {
    for (const n of hub.slice(1)) edge(kind, kind === 'card' ? hub[0] : n, kind === 'card' ? n : hub[0]);
    let remaining = total - 3;
    for (let lap = 0; remaining; lap++) {
      for (const bank of pages)
        for (const [i, n] of bank.entries()) {
          if (!remaining) break;
          edge(kind, n, bank[(i + offset + lap) % bank.length]);
          remaining--;
        }
    }
  }
  // 172 hub references (both directions) plus 6 internal facts and 12 portals = 190.
  const weights = [6, 32, 4, 19, 18, 5, 16, 13, 12, 18, 15, 14];
  pages.forEach((bank, b) => {
    for (let i = 0; i < weights[b]; i++) {
      const a = hub[((i % bank.length) + Math.floor(i / bank.length)) % 4],
        n = bank[i % bank.length];
      if (i % 3 === 0) edge('wiki', n, a);
      else edge('wiki', a, n);
    }
  });
  // Cross-topic citations concentrate among three topics; lighter references
  // elsewhere prevent the synthetic graph from being a pure star.
  for (let i = 0; i < 80; i++) {
    const [a, b] =
      i < 60
        ? [
            [0, 2],
            [5, 0],
            [2, 5],
          ][i % 5 < 2 ? 0 : i % 5 < 4 ? 1 : 2]
        : [1 + (i % 10), 1 + ((i + 3) % 11)];
    edge('wiki', pages[a][i % pages[a].length], pages[b][Math.floor(i / pages[a].length) % pages[b].length]);
  }
  return graph;
}

if (import.meta.main) console.log(JSON.stringify(wikiLibrary()));
