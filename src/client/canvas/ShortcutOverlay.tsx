import { isHostedWorkbench, isReadOnlyBoard } from '../state/workbench-transport';
import { isMac, modChord } from '../utils/platform';

interface ShortcutGroup {
  title: string;
  shortcuts: Array<{ keys: string; desc: string; edit?: true }>;
}

const GROUPS: ShortcutGroup[] = [
  {
    title: 'Tools',
    shortcuts: [
      { keys: 'V', desc: 'Select tool — drag empty space to lasso', edit: true },
      { keys: 'Space (hold)', desc: 'Pan — drag anywhere moves the board' },
      { keys: 'A', desc: 'Annotate — draw on the canvas', edit: true },
    ],
  },
  {
    title: 'Navigation',
    shortcuts: [
      { keys: modChord('K'), desc: 'Command palette — search cards & actions', edit: true },
      { keys: 'Tab / Shift+Tab', desc: 'Cycle through cards' },
      { keys: '\u2190 \u2191 \u2192 \u2193', desc: 'Walk graph along edges (when card focused)' },
      { keys: 'F', desc: 'Fit all cards on screen' },
      { keys: modChord('0'), desc: 'Reset viewport to origin' },
      { keys: `${modChord('+')} / ${modChord('\u2212')}`, desc: 'Zoom in / out' },
    ],
  },
  {
    title: 'Creation',
    shortcuts: [
      { keys: 'M', desc: 'New markdown note', edit: true },
      { keys: 'I / W / H', desc: 'New image / webpage / HTML surface', edit: true },
      { keys: 'Shift+F', desc: 'New file card (workspace path)', edit: true },
      { keys: 'G / Shift+G', desc: 'Group the selection (new frame when empty) / ungroup', edit: true },
      { keys: 'Double-click', desc: 'Open actions on a card or create menu on canvas', edit: true },
      { keys: 'Drag port \u2192 card', desc: 'Connect two cards (hover to reveal ports)', edit: true },
    ],
  },
  {
    title: 'Selection',
    shortcuts: [
      { keys: 'Click', desc: 'Focus card (highlights neighbors & edges)' },
      { keys: 'Shift+Click', desc: 'Toggle card in multi-selection' },
      { keys: 'Drag empty space', desc: 'Lasso select multiple cards' },
      {
        keys: isMac ? 'Delete / \u232b' : 'Delete / Backspace',
        desc: 'Delete the selection (or the focused card)',
        edit: true,
      },
      {
        keys: isMac ? '\u2318Z / \u21e7\u2318Z' : 'Ctrl+Z / Ctrl+Y',
        desc: 'Undo / redo — agent edits included',
        edit: true,
      },
      { keys: 'Esc', desc: 'Close overlay first, then clear selection and view filters' },
    ],
  },
  {
    title: 'View',
    shortcuts: [
      { keys: '?', desc: 'Toggle this shortcut overlay' },
      { keys: 'Minimap', desc: 'Click/drag to navigate (toggle in the rail)' },
      { keys: 'Right-drag', desc: 'Pan the board from anywhere' },
    ],
  },
];

export function ShortcutOverlay({ onClose }: { onClose: () => void }) {
  // Someone who can only read a hosted board sees the shortcuts that work there.
  const groups = isReadOnlyBoard()
    ? GROUPS.map((g) => ({ ...g, shortcuts: g.shortcuts.filter((s) => !s.edit) })).filter((g) => g.shortcuts.length)
    : GROUPS;
  return (
    <div class="shortcut-overlay-backdrop" onMouseDown={onClose}>
      <div class="shortcut-overlay" onMouseDown={(e) => e.stopPropagation()}>
        <div class="shortcut-overlay-header">
          <span class="shortcut-overlay-title">Keyboard Shortcuts</span>
          <span class="shortcut-overlay-hint">
            Press <kbd>?</kbd> or <kbd>Esc</kbd> to close
          </span>
        </div>
        <div class="shortcut-overlay-body">
          {groups.map((group) => (
            <div key={group.title} class="shortcut-group">
              <div class="shortcut-group-title">{group.title}</div>
              {group.shortcuts.map((s) => (
                <div key={s.keys} class="shortcut-row">
                  <kbd class="shortcut-keys">{s.keys}</kbd>
                  <span class="shortcut-desc">
                    {isHostedWorkbench() && s.desc.startsWith('Undo / redo')
                      ? 'Undo / redo — available in the local workbench only'
                      : s.desc}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
