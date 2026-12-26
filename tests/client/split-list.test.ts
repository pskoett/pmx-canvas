import { expect, test } from 'bun:test';
import { itemTitle, splitList } from '../../src/client/canvas/split-list';

test('splits a list into its top-level ideas and keeps the text around it', () => {
  expect(splitList('Dark mode\r\nOffline boards\r\n\r\nVoice notes\r\n')).toEqual({
    items: ['Dark mode', 'Offline boards', 'Voice notes'],
    intro: '',
  });
  expect(
    splitList(
      '# Ideas\nHere are two:\n\n1. **Dark mode**\n   - For night work\n     and trains\n\n2) [x] Offline boards\n   Shipped in May',
    ),
  ).toEqual({
    items: ['**Dark mode**\n- For night work\n  and trains', '- [x] Offline boards\n  Shipped in May'],
    intro: '# Ideas\nHere are two:',
  });
  expect(splitList('- a\n* b\n• c')?.items).toEqual(['a', 'b', 'c']);
});

test('offers no split where it would pull text apart', () => {
  for (const [why, text] of Object.entries({
    'one line': 'One idea',
    'two plain lines': 'Dear Sam\nSee you Monday',
    'one item': '- Only idea',
    'a long paragraph': `Short\nAlso short\n${'word '.repeat(50)}`,
    'indented code': 'function a() {\n  return 1;\n}',
    'fenced code': '- a\n- b\n```\n- c\n```',
    'a table': '| a | b |\n| - | - |\n| 1 | 2 |',
    'headed text': '# Title\nIntro\nMore',
    'text between items': '1. One\n\nAbout one\n\n2. Two',
    'text after the list': '- One\n- Two\nWhich do you like?',
    'too many cards': Array.from({ length: 51 }, (_, i) => `- Idea ${i}`).join('\n'),
  }))
    expect(splitList(text), why).toBeNull();
});

test('titles a card from the first line of its idea', () => {
  expect(itemTitle('**Dark mode** for [night](https://example.com) work\n- detail')).toBe('Dark mode for night work');
  expect(itemTitle('- [x] Offline boards\n  Shipped in May')).toBe('Offline boards');
  expect(itemTitle('x'.repeat(90))).toBe(`${'x'.repeat(79)}…`);
});
