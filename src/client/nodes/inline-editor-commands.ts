/** Shared contentEditable command helpers used by both the inline editor
 *  and its floating toolbar. Kept in a module that neither component
 *  depends on transitively so we don't get a circular import. */
import { askText } from '../canvas/TextPrompt';

/** Prompt for a URL and insert it as a link on the current selection.
 *  Rejects `javascript:` and `data:` schemes so a link can't execute script
 *  when clicked. Uses the in-canvas prompt (`window.prompt` is a silent no-op
 *  in embedded panes); the selection is saved before the dialog takes focus
 *  and restored before inserting. */
export function promptAndInsertLink(): void {
  const selection = window.getSelection();
  const saved = selection && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null;
  void askText('Link URL', 'https://example.com').then((url) => {
    if (!url) return;
    const target = URL.parse(url, document.baseURI);
    if (!target || !['http:', 'https:', 'mailto:', 'tel:'].includes(target.protocol)) return;
    if (saved) {
      const restore = window.getSelection();
      restore?.removeAllRanges();
      restore?.addRange(saved);
    }
    document.execCommand('createLink', false, url);
  });
}

/** Wrap the current non-empty selection in an inline `<code>` element and
 *  place the caret immediately after the new element. No-op on collapsed
 *  selections. */
export function wrapSelectionInCode(): void {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  if (range.collapsed) return;
  const text = range.toString();
  const code = document.createElement('code');
  code.textContent = text;
  range.deleteContents();
  range.insertNode(code);
  // Build a fresh range after the inserted node — `deleteContents` mutates
  // the original range's boundaries in a way that behaves inconsistently
  // across browsers on selections spanning block boundaries.
  const after = document.createRange();
  after.setStartAfter(code);
  after.setEndAfter(code);
  sel.removeAllRanges();
  sel.addRange(after);
}
