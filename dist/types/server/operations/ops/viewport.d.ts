import { type CanvasNodeState } from '../../canvas-state.js';
import { type Operation, type OperationContext } from '../types.js';
export declare function focusNodeCore(node: CanvasNodeState, noPan: boolean, source: 'api' | 'sdk', emit: OperationContext['emit']): import("../../ax-state.js").PmxAxFocusState;
export declare const viewportOperations: Operation[];
