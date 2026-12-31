import { useCallback } from 'preact/hooks';
import { selectionLinks } from '../../shared/relations.js';
import { activeBoardId } from '../state/boards-store';
import { IconArrange, IconClose } from '../icons';
import {
  addContextPins,
  alignSelection,
  arrangeSelection,
  clearSelection,
  contextPinnedNodeIds,
  distributeSelection,
  edges,
  expandNode,
  nodes,
  openGroup,
  selectedNodeIds,
  toggleContextPin,
} from '../state/canvas-store';
import { isReadOnlyBoard, isTouchDevice } from '../state/workbench-transport';
import { EXPANDABLE_TYPES } from '../types';
import { requestOk, createGroupFromClient, removeNodeFromClient } from '../state/intent-bridge';
import { BarHint } from './BarHint';
import { useChromeHeight } from './use-chrome-height';
import { openBoardMove } from './BoardMoveDialog';
import { showAgentLauncher, startAmpAgent } from './start-agent';

/**
 * Floating bottom-center bar for a multi-selection (rail-chrome-v2 phase 7,
 * design item 13): count, align left/top, distribute, auto-arrange, Group (G),
 * Connect, Pin to agent context, delete. Restyle over the existing handlers —
 * the geometry actions live in the store and persist like a drag does.
 */
export function SelectionBar({ onMore }: { onMore?: (e: MouseEvent, nodeId: string) => void }) {
  const selection = selectedNodeIds.value;
  const count = selection.size;
  const missing = count > 1 ? selectionLinks([...selection], edges.value.values()).missing : 0;
  const barRef = useChromeHeight('--selection-bar-height');

  const handlePinContext = useCallback(() => {
    const ids = Array.from(selectedNodeIds.value);
    if (ids.length === 0) return;
    addContextPins(ids);
    clearSelection();
  }, []);

  const handleGroup = useCallback(() => {
    const ids = Array.from(selectedNodeIds.value);
    if (ids.length === 0) return;
    createGroupFromClient({ title: 'Group', childIds: ids });
    clearSelection();
  }, []);

  async function handleConnect() {
    const result = await requestOk('connectSelection', '/api/canvas/connect-selection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeIds: [...selection], expectedCount: missing, expectedBoardId: activeBoardId.value }),
    });
    if (result.ok && selectedNodeIds.value === selection) clearSelection();
  }

  const handleDelete = useCallback(() => {
    const ids = Array.from(selectedNodeIds.value);
    for (const id of ids) {
      void removeNodeFromClient(id);
    }
    clearSelection();
  }, []);

  if (count === 0) return null;
  const many = count >= 2;
  // A card's own header buttons shrink with the zoom. On a phone or tablet the bar
  // carries the same actions for one selected card at finger size.
  const node = !many && isTouchDevice() ? nodes.value.get([...selection][0]!) : undefined;
  if (node) {
    const pinned = contextPinnedNodeIds.value.has(node.id);
    const readOnly = isReadOnlyBoard();
    const edits = node.type === 'markdown' && !readOnly;
    return (
      <div class="selection-bar" role="toolbar" aria-label="Selection" ref={barRef}>
        {node.type === 'group' ? (
          <button type="button" class="selection-bar-action" onClick={() => openGroup(node.id)}>
            Open
          </button>
        ) : (
          EXPANDABLE_TYPES.has(node.type) && (
            <button
              type="button"
              class="selection-bar-action"
              onClick={() => expandNode(node.id, edits ? 'edit' : 'read')}
            >
              {edits ? 'Edit' : 'Open'}
            </button>
          )
        )}
        {!readOnly && (
          <>
            <button type="button" class="selection-bar-action is-pin" onClick={() => toggleContextPin(node.id)}>
              <span aria-hidden="true">✦</span>
              {pinned ? 'Unpin' : 'Pin as context'}
            </button>
            <button
              type="button"
              class="selection-bar-action"
              aria-haspopup="menu"
              onClick={(event) => onMore?.(event, node.id)}
            >
              More
            </button>
          </>
        )}
        <button type="button" class="selection-bar-icon" onClick={clearSelection} aria-label="Clear selection">
          <IconClose size={14} />
        </button>
      </div>
    );
  }
  return (
    <div class="selection-bar" role="toolbar" aria-label="Selection" ref={barRef}>
      <span class="selection-bar-count">
        {count} card{count !== 1 ? 's' : ''} selected
      </span>
      {many && (
        <>
          <span class="selection-bar-sep" />
          <BarHint label="Align left" side="up">
            <button
              type="button"
              class="selection-bar-icon"
              aria-label="Align left"
              onClick={() => alignSelection('left')}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="round"
                aria-hidden="true"
              >
                <line x1="2.5" y1="2" x2="2.5" y2="14" />
                <rect x="5" y="3.5" width="8" height="3.5" rx="1" />
                <rect x="5" y="9" width="5" height="3.5" rx="1" />
              </svg>
            </button>
          </BarHint>
          <BarHint label="Align top" side="up">
            <button
              type="button"
              class="selection-bar-icon"
              aria-label="Align top"
              onClick={() => alignSelection('top')}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="round"
                aria-hidden="true"
              >
                <line x1="2" y1="2.5" x2="14" y2="2.5" />
                <rect x="3.5" y="5" width="3.5" height="8" rx="1" />
                <rect x="9" y="5" width="3.5" height="5" rx="1" />
              </svg>
            </button>
          </BarHint>
          <BarHint
            label="Distribute horizontally"
            body="Evens the gaps. A selection that cannot fit flows into a clean row instead of overlapping."
            side="up"
          >
            <button
              type="button"
              class="selection-bar-icon"
              aria-label="Distribute"
              disabled={count < 3}
              onClick={() => distributeSelection()}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                aria-hidden="true"
              >
                <rect x="1.5" y="5" width="3.5" height="6" rx="1" />
                <rect x="6.25" y="5" width="3.5" height="6" rx="1" />
                <rect x="11" y="5" width="3.5" height="6" rx="1" />
              </svg>
            </button>
          </BarHint>
          <BarHint label="Auto-arrange selection" side="up">
            <button
              type="button"
              class="selection-bar-icon"
              aria-label="Auto-arrange"
              onClick={() => arrangeSelection()}
            >
              <IconArrange size={14} />
            </button>
          </BarHint>
          <span class="selection-bar-sep" />
          <BarHint label="Group the selection" shortcut="G" side="up">
            <button type="button" class="selection-bar-action" onClick={handleGroup}>
              <svg
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-dasharray="3 2.5"
                aria-hidden="true"
              >
                <rect x="1.5" y="1.5" width="13" height="13" rx="2" />
              </svg>
              Group
            </button>
          </BarHint>
          <BarHint label={missing ? 'Connect pairs without a link' : 'Every pair already has a link'} side="up">
            <button type="button" class="selection-bar-action" disabled={!missing} onClick={handleConnect}>
              Connect · {missing} {missing === 1 ? 'link' : 'links'}
            </button>
          </BarHint>
        </>
      )}
      <BarHint label="Move to new board" side="up">
        <button
          type="button"
          class="selection-bar-icon"
          aria-label="Move to new board"
          onClick={() => openBoardMove([...selectedNodeIds.value])}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            aria-hidden="true"
          >
            <path d="M6 3H2v10h12V9M8 8l6-6M9 2h5v5" />
          </svg>
        </button>
      </BarHint>
      <BarHint label="Pin to agent context" side="up">
        <button type="button" class="selection-bar-action is-pin" onClick={handlePinContext}>
          <span aria-hidden="true">✦</span>
          Pin as context
        </button>
      </BarHint>
      {showAgentLauncher && (
        <BarHint label="Start an agent on these cards" side="up">
          <button
            type="button"
            class="selection-bar-action"
            onClick={() => void startAmpAgent(Array.from(selectedNodeIds.value))}
          >
            Start agent
          </button>
        </BarHint>
      )}
      <span class="selection-bar-sep" />
      <BarHint label="Delete selection" side="up">
        <button type="button" class="selection-bar-icon is-danger" aria-label="Delete selection" onClick={handleDelete}>
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <path d="M2.5 4 H13.5" />
            <path d="M5.5 4 V2.5 H10.5 V4" />
            <path d="M4 4 L4.8 13.5 H11.2 L12 4" />
          </svg>
        </button>
      </BarHint>
      <BarHint label="Clear selection" shortcut="Esc" side="up">
        <button type="button" class="selection-bar-icon" onClick={clearSelection} aria-label="Clear selection">
          <IconClose size={14} />
        </button>
      </BarHint>
    </div>
  );
}
