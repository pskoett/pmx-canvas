import { isAbsolute, relative, resolve, sep } from 'node:path';
import { canvasState, type CanvasNodeState } from './canvas-state.js';
import { emitCanvasLayoutUpdate, type CanvasSizeAdjustment } from './canvas-operations.js';
import { findOpenCanvasPosition } from './placement.js';

const DEFAULT_WEB_ARTIFACT_NODE_SIZE = { width: 960, height: 720 };
export interface WebArtifactCanvasOpenResult {
  nodeId: string;
  url: string;
  sizeAdjustment: CanvasSizeAdjustment;
}

export function resolveWorkspacePath(pathLike: string, cwd?: string): string {
  const workspace = resolve(cwd ?? canvasState.getWorkspaceRoot());
  const resolved = resolve(workspace, pathLike);
  const rel = relative(workspace, resolved);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Path "${pathLike}" resolves outside workspace.`);
  }
  return resolved;
}

export function openWebArtifactInCanvas(input: {
  title: string;
  filePath: string;
  fileSize?: number;
  projectPath?: string;
  content?: string;
  sourceFiles?: string[];
  sourceFileCount?: number;
  sourcePreview?: string;
  deps?: string[];
}): WebArtifactCanvasOpenResult {
  const width = DEFAULT_WEB_ARTIFACT_NODE_SIZE.width;
  const height = DEFAULT_WEB_ARTIFACT_NODE_SIZE.height;
  const pos = findOpenCanvasPosition(canvasState.getLayout().nodes, width, height);
  const id = `artifact-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const url = `/artifact?path=${encodeURIComponent(input.filePath)}`;
  const node: CanvasNodeState = {
    id,
    type: 'mcp-app',
    position: pos,
    size: { width, height },
    zIndex: 1,
    collapsed: false,
    pinned: false,
    data: {
      title: input.title,
      ...(typeof input.content === 'string' ? { content: input.content } : {}),
      url,
      path: input.filePath,
      ...(typeof input.fileSize === 'number' ? { artifactBytes: input.fileSize } : {}),
      ...(typeof input.projectPath === 'string' ? { projectPath: input.projectPath } : {}),
      ...(Array.isArray(input.sourceFiles) ? { sourceFiles: input.sourceFiles } : {}),
      ...(typeof input.sourceFileCount === 'number' ? { sourceFileCount: input.sourceFileCount } : {}),
      ...(typeof input.sourcePreview === 'string' ? { sourcePreview: input.sourcePreview } : {}),
      ...(Array.isArray(input.deps) && input.deps.length > 0 ? { deps: input.deps } : {}),
      trustedDomain: true,
      sourceServer: 'pmx-canvas',
      hostMode: 'hosted',
      viewerType: 'web-artifact',
    },
  };

  canvasState.addNode(node);
  emitCanvasLayoutUpdate();
  return {
    nodeId: id,
    url,
    sizeAdjustment: { requested: { width: null, height: null }, applied: node.size, reason: 'defaulted' },
  };
}
