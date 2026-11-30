import { type JsonRenderSpec } from '../json-render/server.js';
import type { CanvasNodeState } from './canvas-types.js';
export declare function buildJsonRenderNodeUpdate(node: CanvasNodeState, input: {
    title?: string;
    spec: unknown;
}): {
    data: Record<string, unknown>;
    spec: JsonRenderSpec;
};
