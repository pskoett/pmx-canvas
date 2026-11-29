/**
 * File watcher for file-type canvas nodes.
 *
 * Monitors files on disk and pushes content updates to the canvas
 * when they change. This enables real-time file viewing: the agent
 * edits a file, the canvas node updates automatically.
 */

import { watch, existsSync, statSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { canvasState } from './canvas-state.js';
import { applyFileContentToNodeData, readFileNodeContent } from './file-content.js';
import { createBoardLocal } from './board-local.js';

function logFileWatcherWarning(action: string, error: unknown, details?: Record<string, unknown>): void {
  console.warn(`[file-watcher] ${action}`, { error, ...(details ?? {}) });
}

interface WatchedFile {
  path: string;
  nodeIds: Set<string>;
  stop: () => void;
  lastMtime: number;
  lastIno: number;
}

const watcherSets = new Set<Map<string, WatchedFile>>();
function stopWatching(watched: Map<string, WatchedFile>): void {
  for (const entry of watched.values()) entry.stop();
  watched.clear();
}
const boardWatchers = createBoardLocal(
  () => {
    const watched = new Map<string, WatchedFile>();
    watcherSets.add(watched);
    return watched;
  },
  (watched) => {
    stopWatching(watched);
    watcherSets.delete(watched);
  },
);
let onFileChanged: ((nodeId: string) => void) | null = null;

/** Register a callback for when a watched file changes. */
export function onFileNodeChanged(cb: (nodeId: string) => void): void {
  onFileChanged = cb;
}

/** Start watching a file for a given node. */
export function watchFileForNode(nodeId: string, filePath: string): void {
  if (!filePath || !existsSync(filePath)) return;

  const watched = boardWatchers.current;
  const existing = watched.get(filePath);
  if (existing) {
    existing.nodeIds.add(nodeId);
    return;
  }

  try {
    const stat = statSync(filePath);
    const changed = canvasState.bindBoard(() => handleFileChange(filePath));
    let stop: () => void;
    if (process.platform === 'darwin') {
      // macOS may emit no directory event for a rename immediately after watch().
      // Sample the path against the synchronous baseline, not an asynchronously attached inode.
      const timer = setInterval(changed, 250).unref();
      stop = () => clearInterval(timer);
    } else {
      const watcher = watch(dirname(filePath), { persistent: false }, (_eventType, filename) => {
        if (filename !== null && filename.toString() !== basename(filePath)) return;
        changed();
      });
      stop = () => watcher.close();
      watcher.on('error', (error) => {
        logFileWatcherWarning('watch failed', error, { filePath });
        watcher.close();
        watched.delete(filePath);
      });
    }

    watched.set(filePath, {
      path: filePath,
      nodeIds: new Set([nodeId]),
      stop,
      lastMtime: stat.mtimeMs,
      lastIno: stat.ino,
    });
  } catch (error) {
    logFileWatcherWarning('watch setup failed', error, { nodeId, filePath });
  }
}

/** Stop watching a file for a given node. */
export function unwatchFileForNode(nodeId: string, filePath?: string): void {
  const watched = boardWatchers.current;
  for (const [path, entry] of watched) {
    if (filePath && path !== filePath) continue;
    entry.nodeIds.delete(nodeId);
    if (entry.nodeIds.size === 0) {
      entry.stop();
      watched.delete(path);
    }
  }
}

/** Stop all watchers. */
export function unwatchAll(): void {
  for (const watched of watcherSets) stopWatching(watched);
}

export function rewatchAllFileNodes(): void {
  stopWatching(boardWatchers.current);
  for (const node of canvasState.getLayout().nodes) {
    if (node.type === 'file' && typeof node.data.path === 'string') {
      watchFileForNode(node.id, node.data.path);
    }
  }
}

function handleFileChange(filePath: string): void {
  const watched = boardWatchers.current;
  const entry = watched.get(filePath);
  if (!entry) return;

  // Atomic saves replace the inode, sometimes preserving the timestamp.
  try {
    const stat = statSync(filePath, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.mtimeMs === entry.lastMtime && stat.ino === entry.lastIno) return;

    // Shared with node creation, so a file that becomes binary or crosses the
    // text cap updates the same fields here (and drops stale decoded text).
    const content = readFileNodeContent(filePath);
    if (content.kind === 'unavailable') return;
    entry.lastMtime = stat.mtimeMs;
    entry.lastIno = stat.ino;

    // Update all nodes watching this file
    for (const nodeId of entry.nodeIds) {
      const node = canvasState.getNode(nodeId);
      if (!node) continue;
      canvasState.updateNode(nodeId, {
        data: applyFileContentToNodeData({ ...node.data }, content),
      });
      onFileChanged?.(nodeId);
    }
  } catch (error) {
    logFileWatcherWarning('handle file change failed', error, { filePath });
  }
}
