import { expect, test } from 'bun:test';
import { relationshipGroups } from '../../src/client/canvas/graph-model';
import type { MemoryGraphEdge, MemoryGraphNode } from '../../src/shared/memory-graph';

test('two closely linked sets stay distinct across a bridge, independent of folders and input order', () => {
  const nodes: MemoryGraphNode[] = [...'ABCDEF'].map((key, index) => ({
    key,
    boardId: key,
    kind: 'board',
    title: key,
    summary: '',
    inContext: false,
    summaryOnly: true,
    folder: index % 2 ? 'Research' : 'Delivery',
  }));
  const links = ['AB', 'AB', 'AC', 'BC', 'DE', 'DF', 'EF', 'CD'].map(([from, to], i) => {
    const edge: MemoryGraphEdge = {
      id: String(i),
      from,
      to,
      kind: 'wiki',
      source: { boardId: from },
      target: { boardId: to },
      missing: false,
    };
    return { from, to, edges: [edge] };
  });
  for (const result of [
    relationshipGroups(nodes, links),
    relationshipGroups([...nodes].reverse(), [...links].reverse()),
  ]) {
    expect(
      result.map((g) => [
        g.members
          .map((n) => n.key)
          .sort()
          .join(''),
        g.inside,
        [...g.bridges.values()],
      ]),
    ).toEqual([
      ['ABC', 4, [1]],
      ['DEF', 3, [1]],
    ]);
  }
});
