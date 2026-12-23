/**
 * Operation registry entrypoint: imports all ops/* files and registers them
 * (single registration site), and re-exports the transport surfaces.
 */
import { registerOperation } from './registry.js';
import { nodeOperations } from './ops/nodes.js';
import { edgeOperations } from './ops/edges.js';
import { viewportOperations } from './ops/viewport.js';
import { groupOperations } from './ops/groups.js';
import { queryOperations } from './ops/query.js';
import { validateOperations } from './ops/validate.js';
import { annotationOperations } from './ops/annotation.js';
import { snapshotOperations } from './ops/snapshots.js';
import { boardOperations } from './ops/boards.js';
import { memoryGraphOperations } from './ops/memory-graph.js';
import { backupOperations } from './ops/backup.js';
import { exportOperations } from './ops/export.js';
import { jsonRenderOperations } from './ops/json-render.js';
import { axStateOperations } from './ops/ax-state.js';
import { axWorkOperations } from './ops/ax-work.js';
import { axTimelineOperations } from './ops/ax-timeline.js';
import { axAwaitOperations } from './ops/ax-await.js';
import { batchOperations } from './ops/batch.js';
import { webviewOperations } from './ops/webview.js';
import { appOperations } from './ops/app.js';
import { intentOperations } from './ops/intent.js';
import { extAppOperations } from './ops/ext-app.js';
import { axReadOperations } from './ops/ax-read.js';
import { axPresenceOperations } from './ops/ax-presence.js';
import { humanPresenceOperations } from './ops/human-presence.js';
import { canvasWireOperations } from './ops/canvas-wire.js';
import { importOperations } from './ops/imports.js';
import { lifecycleOperations } from './ops/lifecycle.js';
import { messageOperations } from './ops/messages.js';

for (const op of [
  ...lifecycleOperations,
  ...nodeOperations,
  ...edgeOperations,
  ...viewportOperations,
  ...groupOperations,
  ...queryOperations,
  ...validateOperations,
  ...annotationOperations,
  ...snapshotOperations,
  ...boardOperations,
  ...memoryGraphOperations,
  ...backupOperations,
  ...exportOperations,
  ...jsonRenderOperations,
  ...axStateOperations,
  ...axWorkOperations,
  ...axTimelineOperations,
  ...axAwaitOperations,
  ...batchOperations,
  ...webviewOperations,
  ...appOperations,
  ...intentOperations,
  ...extAppOperations,
  ...axReadOperations,
  ...axPresenceOperations,
  ...humanPresenceOperations,
  ...canvasWireOperations,
  ...importOperations,
  ...messageOperations,
]) {
  registerOperation(op);
}

export {
  executeOperation,
  getOperation,
  listOperations,
  registerOperation,
  setOperationEventEmitter,
} from './registry.js';
export { dispatchOperationRoute } from './http.js';
export { runCanvasBatchOperation, type BatchEnvelope } from './ops/batch.js';
// OpenMcpAppCoreResult is the SDK's cast target for executeOperation('mcpapp.open').
export type { OpenMcpAppCoreResult } from './ops/app.js';
export { LocalOperationInvoker, HttpOperationInvoker, type OperationInvoker } from './invoker.js';
export {
  registerOperationTools,
  registerCompositeTools,
  registerOperationHelpTool,
  type OperationToolHost,
} from './mcp.js';
export { compositeToolDefinitions, type CompositeToolDefinition } from './composites.js';
export {
  OperationError,
  defineOperation,
  type Operation,
  type OperationContext,
  type OperationDefinition,
  type OperationExecutionOptions,
  type OperationErrorStatus,
  type OperationProgress,
} from './types.js';
