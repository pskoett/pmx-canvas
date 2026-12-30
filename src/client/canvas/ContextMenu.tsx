import type { ComponentChildren } from 'preact';
import { knowledgeLifecycleEnabled } from '../state/workspace-settings';
import { useCallback, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  contextPinnedNodeIds,
  edges,
  expandNode,
  focusNode,
  nodes,
  openGroup,
  pendingConnection,
  persistLayout,
  removeNode,
  toggleCollapsed,
  toggleContextPin,
  updateNode,
} from '../state/canvas-store';
import {
  createEdgeFromClient,
  createGroupFromClient,
  createNodeFromClient,
  refreshWebpageNodeFromClient,
  removeEdgeFromClient,
  removeNodeFromClient,
  sendIntent,
  setGroupChildrenFromClient,
  ungroupFromClient,
  updateEdgeFromClient,
  updateNodeFromClient,
} from '../state/intent-bridge';
import { canOpenAsSite, openNodeAsSite } from '../nodes/surface-url';
import { isBoxWorkbench, isHostedWorkbench, isTouchDevice } from '../state/workbench-transport';
import { askAgentToImport, attachmentKind, downloadAttachment } from '../nodes/attachments';
import { importFiles } from './import-files';
import { canCopyPrimitiveJson, copyPrimitiveJson } from '../nodes/primitive-copy';
import { askText } from './TextPrompt';
import { createNodeInView } from './create-in-view';
import { openBoardMove } from './BoardMoveDialog';
import { activeBoard, boardIncarnation, setBoardReadme } from '../state/boards-store';
import { openLifecycle } from '../state/knowledge-store';
import { RELATION_KINDS, relationKind } from '../../shared/relations.js';
import { EXPANDABLE_TYPES } from '../types';
import type { CanvasNodeState } from '../types';

export type MenuState =
  | {
      kind: 'node';
      x: number;
      y: number;
      nodeId: string;
    }
  | {
      kind: 'canvas';
      x: number;
      y: number;
      canvasX: number;
      canvasY: number;
    }
  | {
      kind: 'edge';
      x: number;
      y: number;
      edgeId: string;
    };

export function useContextMenu() {
  const [menu, setMenu] = useState<MenuState | null>(null);

  const openNodeMenu = useCallback((e: MouseEvent, nodeId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const trigger = e.detail === 0 && e.target instanceof Element ? e.target.closest('button') : null;
    const bounds = trigger?.getBoundingClientRect();
    setMenu({ kind: 'node', x: bounds?.left ?? e.clientX, y: bounds?.bottom ?? e.clientY, nodeId });
  }, []);

  const openCanvasMenu = useCallback((e: MouseEvent, canvasX: number, canvasY: number) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ kind: 'canvas', x: e.clientX, y: e.clientY, canvasX, canvasY });
  }, []);

  const openEdgeMenu = useCallback((e: MouseEvent, edgeId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ kind: 'edge', x: e.clientX, y: e.clientY, edgeId });
  }, []);

  const closeMenu = useCallback(() => setMenu(null), []);

  useLayoutEffect(() => {
    if (!menu) return;
    const handleClick = () => setMenu(null);
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    document.addEventListener('click', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('click', handleClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, [menu]);

  return { menu, openNodeMenu, openCanvasMenu, openEdgeMenu, closeMenu };
}

interface ContextMenuProps {
  menu: MenuState;
  onClose: () => void;
}

const DEFAULT_GROUP_COLOR = '#4bbcFF';

const GROUP_COLOR_PRESETS = [
  { label: 'Blue', value: '#3b82f6' },
  { label: 'Green', value: '#22c55e' },
  { label: 'Yellow', value: '#eab308' },
  { label: 'Red', value: '#ef4444' },
  { label: 'Gray', value: '#6b7280' },
  { label: 'Purple', value: '#a855f7' },
] as const;

export function ContextMenu({ menu, onClose }: ContextMenuProps) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = root.current;
    const trigger = document.activeElement;
    element?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    return () => {
      if (element?.contains(document.activeElement) && trigger instanceof HTMLElement && trigger.isConnected) {
        // Card controls hide when the menu takes focus. Reveal the opener
        // through its card before restoring focus to the button itself.
        trigger.closest<HTMLElement>('.canvas-node')?.focus({ preventScroll: true });
        trigger.focus({ preventScroll: true });
      }
    };
  }, [menu]);

  let items: MenuItem[];
  if (menu.kind === 'node') {
    const node = nodes.value.get(menu.nodeId);
    if (!node) return null;
    items = buildNodeMenuItems(node);
  } else if (menu.kind === 'edge') {
    // The full edge lifecycle from one menu: relabel, retype, restyle, delete —
    // a drawn edge used to be frozen the moment it existed.
    const edgeId = menu.edgeId;
    const edge = edges.value.get(edgeId);
    const incarnation = boardIncarnation;
    items = [
      {
        label: 'Relation kind…',
        render: () => (
          <label class="relation-kind-control">
            Kind{' '}
            <select
              aria-label="Relation kind"
              value={edge ? relationKind(edge) : ''}
              onChange={(event) => {
                const kind = event.currentTarget.value;
                if (kind === '__custom__') {
                  onClose();
                  void askText('Relation kind', 'An open kind, such as supports').then((value) => {
                    if (value?.trim() && incarnation === boardIncarnation)
                      void updateEdgeFromClient(edgeId, { kind: value.trim() });
                  });
                } else void updateEdgeFromClient(edgeId, { kind });
              }}
            >
              {[
                ...new Set([
                  ...(activeBoard()?.relationVocabulary ?? RELATION_KINDS).map((item) => item.kind),
                  ...(edge ? [relationKind(edge)] : []),
                ]),
              ].map((kind) => (
                <option key={kind} value={kind}>
                  {kind}
                </option>
              ))}
              <option value="__custom__">Custom kind…</option>
            </select>
          </label>
        ),
      },
      {
        label: edge?.reason ? 'Edit why…' : 'Add why…',
        action: () => {
          void askText('Why this relation exists', 'One sentence explaining the link', {
            initial: edge?.reason ?? '',
            allowEmpty: true,
            confirm: 'Save',
          }).then((reason) => {
            if (reason !== null && incarnation === boardIncarnation) void updateEdgeFromClient(edgeId, { reason });
          });
        },
      },
      {
        label: edge?.label
          ? `Edit label “${edge.label.slice(0, 18)}${edge.label.length > 18 ? '…' : ''}”`
          : 'Add label…',
        action: () => {
          void askText('Edge label (empty clears it)', 'label text', {
            initial: edge?.label ?? '',
            allowEmpty: true,
            confirm: 'Save',
          }).then((next) => {
            if (next === null || incarnation !== boardIncarnation) return;
            void updateEdgeFromClient(edgeId, { label: next });
          });
        },
      },
      { separator: true },
      ...(['flow', 'depends-on', 'relation', 'references'] as const).map((type) => ({
        label: `${edge?.type === type ? '✓' : ' '} ${type}`,
        action: () => void updateEdgeFromClient(edgeId, { type }),
      })),
      { separator: true },
      ...(['solid', 'dashed', 'dotted'] as const).map((style) => ({
        label: `${(edge?.style ?? 'solid') === style ? '✓' : ' '} ${style}`,
        action: () => void updateEdgeFromClient(edgeId, { style }),
      })),
      { separator: true },
      {
        label: 'Delete edge',
        danger: true,
        action: () => void removeEdgeFromClient(edgeId),
      },
    ];
  } else {
    items = buildCanvasMenuItems(menu.canvasX, menu.canvasY);
  }
  if (document.documentElement.hasAttribute('data-single-board') && menu.kind !== 'edge') {
    // A linked board cannot open workspace resources or move cards to another board.
    items = items.filter(
      (item) =>
        !item.label ||
        /^(New (work card|note|group)|Focus$|Rename|Expand|Collapse|Pin as context|Unpin from context|Connect from|Display as|Open group|Ungroup|Delete|Group color)/.test(
          item.label,
        ),
    );
  }
  const keyCounts = new Map<string, number>();
  const rowHeight = isTouchDevice() ? 44 : 32;
  const estimatedHeight = items.length * rowHeight + (items.some((item) => item.render) ? 168 : 8);

  // Keep menu on screen
  const adjustedX = Math.min(menu.x, Math.max(12, window.innerWidth - 240));
  const adjustedY = Math.min(menu.y, Math.max(12, window.innerHeight - estimatedHeight));

  return (
    <div
      ref={root}
      role="menu"
      aria-label={menu.kind === 'node' ? 'Card actions' : menu.kind === 'edge' ? 'Edge actions' : 'Canvas actions'}
      class="context-menu"
      style={{
        position: 'fixed',
        left: `${adjustedX}px`,
        top: `${adjustedY}px`,
        zIndex: 10000,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => {
        if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) onClose();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        } else if (e.target instanceof HTMLButtonElement && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
          e.preventDefault();
          const controls = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input, select')];
          const index = controls.indexOf(e.target);
          const next =
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? controls.length - 1
                : (index + (e.key === 'ArrowUp' ? -1 : 1) + controls.length) % controls.length;
          controls[next]?.focus();
        }
      }}
    >
      {items.map((item) => {
        const baseKey = item.separator
          ? 'separator'
          : item.render
            ? 'custom'
            : `${item.label ?? 'item'}:${item.shortcut ?? ''}`;
        const nextCount = (keyCounts.get(baseKey) ?? 0) + 1;
        keyCounts.set(baseKey, nextCount);
        const itemKey = `${baseKey}:${nextCount}`;

        if (item.separator) {
          return <div key={itemKey} class="context-menu-separator" />;
        }

        if (item.render) {
          return (
            <div key={itemKey} class="context-menu-custom">
              {item.render(onClose)}
            </div>
          );
        }

        return (
          <button
            key={itemKey}
            type="button"
            role="menuitem"
            disabled={!item.action}
            class={`context-menu-item${item.danger ? ' is-danger' : ''}`}
            onClick={() => {
              item.action?.();
              onClose();
            }}
          >
            <span class="context-menu-label">{item.label}</span>
            {item.shortcut && <span class="context-menu-shortcut">{item.shortcut}</span>}
          </button>
        );
      })}
    </div>
  );
}

interface MenuItem {
  label?: string;
  shortcut?: string;
  action?: () => void;
  separator?: boolean;
  /** Destructive item — rendered in the danger color. */
  danger?: boolean;
  render?: (onClose: () => void) => ComponentChildren;
}

function getNodeLocalPath(node: CanvasNodeState): string | null {
  const path = typeof node.data.path === 'string' ? node.data.path.trim() : '';
  return path || null;
}

function normalizeHexColor(color: string): string {
  const trimmed = color.trim().toLowerCase();
  const shortMatch = trimmed.match(/^#([0-9a-f]{3})$/);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].split('');
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return trimmed;
}

function currentGroupColor(node: CanvasNodeState): string | null {
  if (typeof node.data.color !== 'string' || !node.data.color.trim()) return null;
  return normalizeHexColor(node.data.color);
}

function groupColorInputValue(node: CanvasNodeState): string {
  const color = currentGroupColor(node);
  return color && /^#[0-9a-f]{6}$/.test(color) ? color : normalizeHexColor(DEFAULT_GROUP_COLOR);
}

function applyGroupColor(node: CanvasNodeState, color: string | null): void {
  const nextColor = color ? normalizeHexColor(color) : null;
  updateNode(node.id, { data: { ...node.data, color: nextColor } });
  void updateNodeFromClient(node.id, { data: { color: nextColor } });
}

function renderGroupColorSection(node: CanvasNodeState, onClose: () => void): ComponentChildren {
  const activeColor = currentGroupColor(node);

  return (
    <div class="context-menu-section">
      <div class="context-menu-section-header">
        <span class="context-menu-section-label">Group color</span>
        <button
          type="button"
          class="context-menu-reset"
          onClick={() => {
            applyGroupColor(node, null);
            onClose();
          }}
        >
          Theme default
        </button>
      </div>

      <div class="context-menu-color-grid">
        {GROUP_COLOR_PRESETS.map((preset) => {
          const normalizedPreset = normalizeHexColor(preset.value);
          const active = activeColor === normalizedPreset;
          return (
            <button
              key={preset.value}
              type="button"
              class={`context-menu-color-swatch${active ? ' active' : ''}`}
              aria-label={`Set group color to ${preset.label}`}
              style={{ '--swatch-color': preset.value }}
              onClick={() => {
                applyGroupColor(node, preset.value);
                onClose();
              }}
            >
              <span class="context-menu-color-dot" style={{ '--swatch-color': preset.value }} />
              <span>{preset.label}</span>
            </button>
          );
        })}
      </div>

      <label class="context-menu-color-custom">
        <span>Custom</span>
        <input
          type="color"
          class="context-menu-color-input"
          aria-label="Custom group color"
          value={groupColorInputValue(node)}
          onClick={(e) => e.stopPropagation()}
          onInput={(e) => {
            applyGroupColor(node, (e.currentTarget as HTMLInputElement).value);
            onClose();
          }}
        />
      </label>
    </div>
  );
}

function centeredPosition(
  canvasX: number,
  canvasY: number,
  width: number,
  height: number,
): {
  x: number;
  y: number;
} {
  return {
    x: canvasX - width / 2,
    y: canvasY - height / 2,
  };
}

function titleFromResource(raw: string, fallback: string): string {
  const trimmed = raw.trim().replace(/[?#].*$/, '');
  const parts = trimmed.split('/').filter(Boolean);
  return parts.at(-1) || fallback;
}

async function createPromptedNode(opts: {
  promptLabel: string;
  type: 'webpage' | 'file' | 'image';
  canvasX: number;
  canvasY: number;
  width: number;
  height: number;
  placeholder?: string;
  titleFallback: string;
  errorMessage: string;
}): Promise<void> {
  // In-canvas prompt: `window.prompt` (and `window.alert`) are silent no-ops
  // in embedded browser panes — these menu items "did nothing" there.
  const value = await askText(opts.promptLabel, opts.placeholder ?? '');
  if (!value) return;
  const trimmed = value.trim();
  if (!trimmed) return;

  const position = centeredPosition(opts.canvasX, opts.canvasY, opts.width, opts.height);
  const result = await createNodeFromClient({
    type: opts.type,
    ...(opts.type !== 'webpage' ? { title: titleFromResource(trimmed, opts.titleFallback) } : {}),
    content: trimmed,
    x: position.x,
    y: position.y,
    width: opts.width,
    height: opts.height,
  });

  if (!result.ok) {
    console.error(`[canvas-menu] ${opts.errorMessage}`);
  }
}

function buildCanvasMenuItems(canvasX: number, canvasY: number): MenuItem[] {
  const local = !isBoxWorkbench() && !isHostedWorkbench();
  const pick = (accept = '') => {
    const incarnation = boardIncarnation;
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = accept;
    input.onchange = () => {
      if (input.files?.length && incarnation === boardIncarnation) {
        void importFiles(Array.from(input.files), canvasX, canvasY, 'click');
      }
    };
    input.click();
  };
  const items: MenuItem[] = [
    {
      label: 'New work card',
      action: () => {
        const width = 360;
        const height = 200;
        const position = centeredPosition(canvasX, canvasY, width, height);
        void createNodeFromClient({
          type: 'status',
          title: 'New work card',
          data: { workState: 'todo' },
          x: position.x,
          y: position.y,
          width,
          height,
        });
      },
    },
    {
      label: 'New note',
      action: () => {
        const width = 520;
        const height = 360;
        const position = centeredPosition(canvasX, canvasY, width, height);
        void createNodeInView({
          type: 'markdown',
          title: 'New note',
          x: position.x,
          y: position.y,
          width,
          height,
        });
      },
    },
    {
      label: 'Open webpage...',
      action: () => {
        void createPromptedNode({
          promptLabel: 'Webpage URL:',
          type: 'webpage',
          canvasX,
          canvasY,
          width: 520,
          height: 420,
          placeholder: 'https://example.com',
          titleFallback: 'Webpage',
          errorMessage: 'Could not create webpage card. Enter a valid http(s) URL.',
        });
      },
    },
    { label: 'Open file...', action: () => pick() },
    { label: 'Open image...', action: () => pick('image/*') },
  ];
  if (local)
    items.push({
      label: 'Link workspace file...',
      action: () => {
        void createPromptedNode({
          promptLabel: 'Workspace path or absolute file path:',
          type: 'file',
          canvasX,
          canvasY,
          width: 720,
          height: 500,
          placeholder: 'src/server/server.ts',
          titleFallback: 'File',
          errorMessage: 'Could not create file card. Check the path and try again.',
        });
      },
    });
  items.push(
    {
      label: local ? 'Link image path or URL...' : 'Link image URL...',
      action: () => {
        void createPromptedNode({
          promptLabel: local ? 'Image path, URL, or data URI:' : 'Image URL or data URI:',
          type: 'image',
          canvasX,
          canvasY,
          width: 480,
          height: 360,
          placeholder: local ? 'artifacts/architecture.png' : 'https://example.com/diagram.png',
          titleFallback: 'Image',
          errorMessage: 'Could not create image card. Check the image source and try again.',
        });
      },
    },
    {
      label: 'Link to board…',
      action: () => window.dispatchEvent(new CustomEvent('pmx-open-board-link')),
    },
    { separator: true },
    {
      label: 'New group',
      action: () => {
        const width = 600;
        const height = 400;
        const position = centeredPosition(canvasX, canvasY, width, height);
        void createGroupFromClient({
          title: 'Group',
          x: position.x,
          y: position.y,
          width,
          height,
        });
      },
    },
  );
  return items;
}

function buildNodeMenuItems(node: CanvasNodeState): MenuItem[] {
  const items: MenuItem[] = [];
  const localPath = getNodeLocalPath(node);

  if (knowledgeLifecycleEnabled.value) items.push({ label: 'Review', action: () => openLifecycle(node.id) });

  // S2: Delegate to focusNode() which centers, brings to front, and persists
  items.push({
    label: 'Focus',
    action: () => focusNode(node.id),
  });

  if (!(node.type === 'status' && typeof node.data.workItemId === 'string'))
    items.push({
      label: 'Rename…',
      action: () => {
        void askText('Rename card', 'Card title', {
          initial: typeof node.data.title === 'string' ? node.data.title : '',
          confirm: 'Save',
        }).then((title) => {
          if (!title?.trim()) return;
          void updateNodeFromClient(node.id, { title: title.trim() });
        });
      },
    });

  // Expand into full-viewport overlay for focused work
  if (EXPANDABLE_TYPES.has(node.type)) {
    items.push({
      label: 'Expand',
      shortcut: '⤢',
      action: () => expandNode(node.id),
    });
  }

  // Collapse/Expand
  items.push({
    label: node.collapsed ? 'Expand' : 'Collapse',
    action: () => toggleCollapsed(node.id),
  });

  // Open as site — full-page standalone view of this node's surface, served
  // from /api/canvas/surface/:id (same document as the canvas iframe). Opens
  // via the system browser so embedded hosts do not trap it in their webview.
  if (canOpenAsSite(node)) {
    items.push({
      label: 'Open in new tab',
      action: () => void openNodeAsSite(node),
    });
  }

  // Context pin — add/remove from the human-curated agent context (report #63).
  // This is the PRIMARY "pin" in PMX's model ("pin nodes to curate context"); it
  // matches the SelectionBar's "Pin as context" and updates the context count + the
  // node's ctx-pin indicator. Listed first so the obvious "Pin" verb maps to context.
  const isCtxPinned = contextPinnedNodeIds.value.has(node.id);
  items.push({
    label: isCtxPinned ? 'Unpin from context' : 'Pin as context',
    action: () => toggleContextPin(node.id),
  });

  // Position lock — a distinct, secondary feature (exclude from auto-arrange). Renamed
  // off the word "Pin" so it no longer collides with context pinning (report #63), and
  // now persists like every other layout mutation.
  items.push({
    label: node.pinned ? 'Unlock position' : 'Lock position (no auto-arrange)',
    action: () => {
      const pinned = !node.pinned;
      updateNode(node.id, { pinned });
      void updateNodeFromClient(node.id, { pinned });
      persistLayout();
    },
  });

  // ── Edge connection ──
  const pending = pendingConnection.value;
  if (pending && pending.from !== node.id) {
    const sourceNode = nodes.value.get(pending.from);
    const sourceTitle = sourceNode ? ((sourceNode.data.title as string) || sourceNode.id).slice(0, 20) : pending.from;
    items.push({
      label: `Connect from "${sourceTitle}"`,
      action: () => {
        createEdgeFromClient(pending.from, node.id, 'relation');
        pendingConnection.value = null;
      },
    });
  }

  items.push({
    label: pending ? 'Connect from here (replace)' : 'Connect from here',
    action: () => {
      pendingConnection.value = { from: node.id };
    },
  });
  items.push({
    label: 'Connect to a card on another board…',
    action: () => window.dispatchEvent(new CustomEvent('pmx-open-board-link', { detail: { sourceNodeId: node.id } })),
  });

  // Show edge count
  const edgeCount = Array.from(edges.value.values()).filter(
    (e) => e.from === node.id || (!e.toBoardId && e.to === node.id),
  ).length;
  if (edgeCount > 0) {
    items.push({
      label: `${edgeCount} edge${edgeCount !== 1 ? 's' : ''} connected`,
    });
  }

  items.push({ separator: true });

  // Type-specific
  if (attachmentKind(node)) {
    items.push(
      { label: 'Download original', action: () => void downloadAttachment(node) },
      { label: 'Ask agent to import', action: () => void askAgentToImport(node) },
      {
        render: () => (
          <p class="context-menu-note">Allows the agent to process this file with its tools and model provider.</p>
        ),
      },
    );
  }
  if (canCopyPrimitiveJson(node)) {
    items.push({ label: 'Copy JSON', action: () => void copyPrimitiveJson(node.id) });
  }
  if (node.type === 'markdown') {
    items.push({
      label: node.data.display === 'heading' ? 'Display as card' : 'Display as heading',
      action: () =>
        void updateNodeFromClient(node.id, { data: { display: node.data.display === 'heading' ? 'card' : 'heading' } }),
    });
    const board = activeBoard();
    if (board)
      items.push({
        label: board.readmeNodeId === node.id ? 'Remove as README' : 'Set as README',
        action: () => void setBoardReadme(board.id, board.readmeNodeId === node.id ? null : node.id),
      });
  }
  if ((node.type === 'markdown' || node.type === 'file' || node.type === 'image') && localPath) {
    items.push({
      label: 'Open in browser',
      action: () => {
        window.open(`/artifact?path=${encodeURIComponent(localPath)}`, '_blank', 'noopener');
      },
    });
    items.push({
      label: 'Copy path',
      action: () => {
        navigator.clipboard.writeText(localPath);
      },
    });
  }

  if (node.type === 'mcp-app' || node.type === 'json-render' || node.type === 'graph') {
    if (node.data.chartConfig) {
      // Chart ext-app node — chart-specific actions
      const chartTitle = ((node.data.chartConfig as Record<string, unknown>).title as string) || 'chart';
      items.push({
        label: 'Copy chart data',
        action: () => {
          navigator.clipboard.writeText(JSON.stringify(node.data.chartConfig, null, 2));
        },
      });
    } else {
      // Regular MCP app node
      const url = node.data.url as string;
      // Box viewers have one board-scoped tab action, not a navigable raw viewer URL.
      if (!isBoxWorkbench())
        items.push({
          label: 'Open in browser',
          action: () => {
            if (url) window.open(url, '_blank');
          },
        });
      items.push({
        label: 'Focus in TUI',
        action: () => sendIntent('mcp-app-focus', { url }),
      });
      if (node.type === 'json-render' || node.type === 'graph') {
        items.push({
          label: 'Copy spec',
          action: () => {
            navigator.clipboard.writeText(JSON.stringify(node.data.spec ?? node.data.graphConfig ?? {}, null, 2));
          },
        });
      }
    }
  }

  if (node.type === 'webpage') {
    const url = typeof node.data.url === 'string' ? node.data.url : '';
    items.push({
      label: 'Refresh webpage',
      action: () => {
        void refreshWebpageNodeFromClient(node.id);
      },
    });
    items.push({
      label: 'Open in browser',
      action: () => {
        if (url) window.open(url, '_blank', 'noopener');
      },
    });
    items.push({
      label: 'Copy URL',
      action: () => {
        if (url) navigator.clipboard.writeText(url);
      },
    });
  }

  // Group-specific actions
  if (node.type === 'group') {
    const childIds = (node.data.children as string[]) ?? [];
    items.push({ separator: true });
    items.push({ label: 'Open group', action: () => openGroup(node.id) });
    items.push({ label: 'Move to new board', action: () => openBoardMove([node.id]) });
    items.push({
      render: (onClose) => renderGroupColorSection(node, onClose),
    });
    if (childIds.length > 0) {
      items.push({
        label: `Ungroup (${childIds.length} card${childIds.length !== 1 ? 's' : ''})`,
        // Dissolve — the same op an agent's ungroup runs.
        action: () => {
          removeNode(node.id);
          void ungroupFromClient(node.id);
        },
      });
    }
  }

  // A member of a frame can leave it alone — the drag-out gesture ("release
  // to remove") exists but is easy to miss; this is the discoverable path.
  const parentGroupId = typeof node.data.parentGroup === 'string' ? node.data.parentGroup : null;
  const parentGroup = parentGroupId ? nodes.value.get(parentGroupId) : undefined;
  if (parentGroup && parentGroup.type === 'group') {
    const parentTitle =
      typeof parentGroup.data.title === 'string' && parentGroup.data.title ? parentGroup.data.title : 'frame';
    const siblings = Array.isArray(parentGroup.data.children)
      ? (parentGroup.data.children as string[]).filter((childId) => childId !== node.id)
      : [];
    items.push({
      label: `Remove from “${parentTitle}”`,
      action: () => {
        void setGroupChildrenFromClient(parentGroup.id, siblings);
      },
    });
  }

  // Report #64: status nodes are removable like any other node type. Named
  // "Delete" — "Close" did not read as destructive, and a frame's delete
  // deserves the honest caveat that its members stay.
  items.push({ separator: true });
  items.push({
    label: node.type === 'group' ? 'Delete frame (children stay)' : 'Delete',
    danger: true,
    action: () => {
      void removeNodeFromClient(node.id);
    },
  });

  return items;
}
