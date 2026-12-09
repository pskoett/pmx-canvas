import { expect, test } from 'bun:test';
import { mapScene } from '../../src/client/canvas/map-scene';
import { wikiLibrary } from '../fixtures/wiki-library';

test('wiki map projects portal evidence onto the destination tile without rewriting qualified facts', () => {
  const graph = wikiLibrary();
  const root = graph.nodes.find((n) => n.kind === 'board' && n.boardId === 'Wiki')!;
  const scene = mapScene(graph, root, []);
  expect(scene.nodes).toHaveLength(16);
  expect(scene.edges).toHaveLength(190);
  const portal = scene.edges.find((e) => e.kind === 'portal' && e.target.boardId === 'social')!;
  expect(scene.keyFor(portal.source)).toBe(portal.to);
  expect(portal.source.cardId).toBe('portal-social');
  const index = scene.nodes.find((n) => n.title === 'Index')!;
  const direct = mapScene(graph, index, []);
  expect(direct.edges).toHaveLength(49);
  expect(direct.nodes.filter((n) => n.cardId === index.cardId).length).toBeGreaterThan(1);
  expect(direct.nodes.some((n) => n.kind === 'board')).toBe(false);
});
