import { expect, test } from 'bun:test';
import { selectHosted, selectLocal } from '../../src/shared/desktop.js';

test('only an exact saved conversation can resolve competing or pending audiences', () => {
  const a = { workspace: 'team', board: 'same', link: 'first' };
  const b = { workspace: 'private', board: 'same', link: 'second' };
  const interrupted = ['sole', a.workspace, a.link];
  expect(selectLocal('same', [], [a], [], interrupted)).toEqual({ state: 'selected', ...a });
  expect(selectLocal('same', [], [a], [''], interrupted)).toEqual({ state: 'choose' });
  expect(selectLocal('same', [], [b], [], interrupted)).toEqual({ state: 'choose' });
  expect(selectLocal('same', [], [a, b], [], interrupted)).toEqual({ state: 'choose' });
  expect(selectLocal('same', [], [a], ['other'])).toEqual({ state: 'selected', ...a });
  for (const pending of ['', 'same']) expect(selectLocal('same', [], [a], [pending])).toEqual({ state: 'choose' });
  for (const sessions of [
    [a, b],
    [b, a],
  ]) {
    expect(selectLocal('same', [], sessions, [])).toEqual({ state: 'choose' });
    expect(selectLocal('same', ['same'], sessions, [''], ['private', 'second'])).toEqual({ state: 'selected', ...b });
  }
  for (const stale of [
    ['private', 'second'],
    ['team', 'replaced'],
  ]) {
    expect(selectLocal('same', [], [a], [], stale)).toEqual({ state: 'choose' });
  }
  for (const visits of [['other'], ['same', 'same'], ['']]) {
    expect(selectLocal('same', visits, [a], [], ['team', 'first'])).toEqual({ state: 'none' });
  }
  expect(selectLocal('other', [], [a], [])).toEqual({ state: 'none' });
});

test('hosted lookups stay under the origin store, account and project even for identical board IDs', () => {
  const chats = { 'one:YQ==': 'project', 'project:c2FtZQ==': 'team', 'one:Yg==': 'other', 'other:c2FtZQ==': 'private' };
  expect(selectHosted('one', 'YQ==', 'c2FtZQ==', chats)?.workspace).toBe('team');
  expect(selectHosted('one', 'Yg==', 'c2FtZQ==', chats)?.workspace).toBe('private');
  expect(selectHosted('two', 'YQ==', 'c2FtZQ==', chats)?.workspace).toBe('');
  expect(selectHosted('one', 'YQ==', 'Yg==', chats)?.workspace).toBe('');
  expect(selectHosted('one', '', 'c2FtZQ==', chats)).toBeNull();
});
