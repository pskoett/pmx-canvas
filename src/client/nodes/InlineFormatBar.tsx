import type { RefObject } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { BarHint } from '../canvas/BarHint';
import { modChord } from '../utils/platform';
import { promptAndInsertLink, wrapSelectionInCode } from './inline-editor-commands';

const ACTIONS = [
  { command: 'bold', icon: 'B', title: `Bold (${modChord('B')})` },
  { command: 'italic', icon: 'I', title: `Italic (${modChord('I')})` },
  { command: 'strikeThrough', icon: 'S', title: 'Strikethrough' },
  { command: 'code', icon: '{ }', title: 'Inline code' },
  { command: 'formatBlock', value: 'H1', icon: 'H1', title: 'Heading 1' },
  { command: 'formatBlock', value: 'H2', icon: 'H2', title: 'Heading 2' },
  { command: 'formatBlock', value: 'H3', icon: 'H3', title: 'Heading 3' },
  { command: 'formatBlock', value: 'P', icon: '¶', title: 'Paragraph' },
  { command: 'formatBlock', value: 'BLOCKQUOTE', icon: '❝', title: 'Quote' },
  { command: 'insertUnorderedList', icon: '•', title: 'Bullet list' },
  { command: 'insertOrderedList', icon: '1.', title: 'Numbered list' },
  { command: 'link', icon: '🔗', title: `Link (${modChord('K')})` },
];

export function InlineFormatBar({ hostRef, onChange }: { hostRef: RefObject<HTMLElement>; onChange: () => void }) {
  const [hasSelection, setHasSelection] = useState(false);
  useEffect(() => {
    const check = () => {
      const sel = window.getSelection();
      setHasSelection(
        !!sel?.rangeCount && !sel.isCollapsed && !!hostRef.current?.contains(sel.getRangeAt(0).commonAncestorContainer),
      );
    };
    document.addEventListener('selectionchange', check);
    return () => document.removeEventListener('selectionchange', check);
  }, [hostRef]);

  return (
    <div class="md-inline-format-bar" role="group" aria-label="Text formatting" onMouseDown={(e) => e.preventDefault()}>
      {ACTIONS.map(({ command, value, title, icon }) => {
        const disabled = !hasSelection && (command === 'code' || command === 'link');
        return (
          <BarHint key={title} label={disabled ? `${title}: select text first` : title}>
            <button
              type="button"
              class="md-inline-format-btn"
              aria-label={title}
              disabled={disabled}
              onClick={() => {
                hostRef.current?.focus();
                if (command === 'link') promptAndInsertLink();
                else if (command === 'code') {
                  wrapSelectionInCode();
                  onChange();
                } else document.execCommand(command, false, value);
              }}
            >
              {icon}
            </button>
          </BarHint>
        );
      })}
    </div>
  );
}
