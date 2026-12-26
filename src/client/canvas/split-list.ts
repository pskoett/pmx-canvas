const MARKER = /^(?:[-*+•–]|\d{1,3}[.)])\s+(?=\S)/;
const TASK = /^\[[ xX]\]\s/;
const MAX_CARDS = 50;

export interface SplitList {
  items: string[];
  /** Text before the list, which stays in the pasted note. */
  intro: string;
}

/**
 * The separate ideas in pasted text: the top-level items of a bulleted or numbered list, or at
 * least three short plain lines. Null when splitting could pull prose, code or a table apart.
 */
export function splitList(text: string): SplitList | null {
  const lines = text.replace(/\r\n?/g, '\n').trim().split('\n');
  if (lines.some((line) => /^\s*(?:```|~~~|\|)/.test(line))) return null;
  const start = lines.findIndex((line) => MARKER.test(line));
  if (start < 0) {
    const items = lines.map((line) => line.trimEnd()).filter(Boolean);
    const plain = items.length >= 3 && items.every((line) => line.length <= 200 && /^[^\s#>]/.test(line));
    return plain && items.length <= MAX_CARDS ? { items, intro: '' } : null;
  }
  const items: string[][] = [];
  for (const line of lines.slice(start)) {
    if (MARKER.test(line)) items.push([line.replace(MARKER, '')]);
    else if (!line.trim() || /^\s/.test(line)) items.at(-1)!.push(line);
    // An unindented line could belong to the item above it or to the whole list.
    else return null;
  }
  if (items.length < 2 || items.length > MAX_CARDS) return null;
  return {
    items: items.map(([first, ...rest]) => {
      const indent = Math.min(...rest.filter((line) => line.trim()).map((line) => line.search(/\S/)));
      const details = rest.map((line) => line.slice(indent));
      // A task stays a list item, so its box still shows whether it was done.
      const task = TASK.test(first!);
      return (task ? [`- ${first}`, ...details.map((line) => `  ${line}`)] : [first, ...details]).join('\n').trim();
    }),
    intro: lines.slice(0, start).join('\n').trim(),
  };
}

/** A card title from an item's first line, without its Markdown marks. */
export function itemTitle(item: string): string {
  const line = item
    .split('\n', 1)[0]!
    .replace(/^- \[[ xX]\]\s+/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`|~~)/g, '')
    .trim();
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
}
