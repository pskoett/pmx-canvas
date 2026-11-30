import {
  createJsonRenderNodeData,
  inferJsonRenderNodeTitle,
  normalizeAndValidateJsonRenderSpec,
  type JsonRenderSpec,
} from '../json-render/server.js';
import type { CanvasNodeState } from './canvas-types.js';

export function buildJsonRenderNodeUpdate(
  node: CanvasNodeState,
  input: { title?: string; spec: unknown },
): { data: Record<string, unknown>; spec: JsonRenderSpec } {
  if (node.type !== 'json-render') throw new Error(`Node "${node.id}" is not a json-render node.`);
  const spec = normalizeAndValidateJsonRenderSpec(input.spec);
  const currentTitle = typeof node.data.title === 'string' && node.data.title.trim() ? node.data.title : undefined;
  const title = input.title?.trim() || currentTitle || inferJsonRenderNodeTitle(spec);
  // The viewer reads its spec at document load. Bump the version in its URL to reload it.
  const prevVersion = typeof node.data.specVersion === 'number' ? node.data.specVersion : 0;
  return {
    spec,
    data: {
      ...node.data,
      ...createJsonRenderNodeData(node.id, title, spec, { viewerType: 'json-render', specVersion: prevVersion + 1 }),
    },
  };
}
