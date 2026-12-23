import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { peerMessages, type PeerSession } from '../../src/server/peer-messages.js';

function fixture() {
  const db = new Database(':memory:');
  const sessions: PeerSession[] = ['first', 'second', 'third'].map((id) => ({
    id,
    owner: 'one',
    label: 'Agent',
    canShare: true,
    visible: () => true,
  }));
  const store = peerMessages(db, () => sessions);
  const peers = (id: string, board = 'board') => store.run(board, id, { action: 'peers' }).peers!;
  const target = peers('first')[0]!.id;
  const send = (input: Record<string, unknown> = {}) => {
    const result = store.run('board', 'first', {
      action: 'send',
      target,
      message: 'Check the recording',
      requestId: crypto.randomUUID(),
      ...input,
    });
    if (!result.id) throw new Error('Missing message receipt');
    return result;
  };
  const claim = (id = 'second') => store.run('board', id, { action: 'claim' }).messages!;
  return { db, sessions, store, peers, target, send, claim };
}

test('private session keys are not routes, and a reply belongs to the same pair', () => {
  const { peers, store, send, target, claim } = fixture();
  const from = peers('second')[0]!.id;
  expect(peers('first')).toEqual([
    { id: target, label: 'Agent' },
    { id: expect.any(String), label: 'Agent' },
  ]);
  expect(() => send({ target: from })).toThrow();
  expect(() => send({ target: peers('first', 'other')[0]!.id })).toThrow();
  expect(() => store.run('board', target, { action: 'claim' })).toThrow();
  const { id } = send();
  expect(claim('third')).toEqual([]);
  expect(store.view('board', 'third').messages).toEqual([]);
  expect(claim()[0]?.from).toEqual({ id: from, label: 'Agent' });
  const reply = { action: 'send', target: from, message: 'Confirmed', replyTo: id, requestId: crypto.randomUUID() };
  expect(() => store.run('board', 'third', reply)).toThrow();
  store.run('board', 'second', reply);
  store.run('board', 'second', reply);
  expect(claim('first')).toMatchObject([{ replyTo: id, message: 'Confirmed' }]);
});

test('a buffered claim cannot leave after the sender loses access', () => {
  const { store, sessions, send, claim } = fixture();
  const { id } = send();
  claim();
  store.assertDelivery('board', 'second', [id]);
  expect(() => store.assertDelivery('board', 'third', [id])).toThrow();
  const sender = sessions.shift()!;
  expect(() => store.assertDelivery('board', 'second', [id])).toThrow();
  sessions.unshift(sender);
  expect(() => store.assertDelivery('board', 'second', [id])).toThrow();
});

test('retry after a lost response or reader crash preserves identity and acknowledgment', () => {
  const { db, store, send, claim } = fixture();
  const requestId = crypto.randomUUID();
  const sent = send({ requestId });
  expect(send({ requestId })).toEqual(sent);
  expect(() => send({ requestId, message: 'different' })).toThrow();
  const mark = { action: 'mark', id: sent.id };
  expect(() => store.run('board', 'second', mark)).toThrow();
  const first = claim();
  expect(first).toHaveLength(1);
  expect(claim()).toEqual([]);
  db.exec('UPDATE peer_messages SET lease=1');
  expect(claim()).toEqual(first);
  expect(() => store.run('board', 'third', mark)).toThrow();
  for (let i = 0; i < 2; i++) expect(store.run('board', 'second', mark)).toEqual({ ...sent, status: 'received' });
  expect(claim()).toEqual([]);
  db.exec('UPDATE peer_messages SET created=0');
  expect(store.view('board', 'first').messages).toEqual([]);
});

test('both editors must opt in and queued work never revives after consent, scope or session loss', () => {
  const { sessions, store, peers, send, claim } = fixture();
  const recipient = sessions[1]!;
  recipient.owner = 'two';
  expect(peers('second')).toEqual([]);
  store.setMode('board', 'first', 'shared');
  expect(() => send()).toThrow();
  store.setMode('board', 'second', 'shared');
  send();
  store.setMode('board', 'first', 'own');
  store.setMode('board', 'first', 'shared');
  expect(claim()).toEqual([]);
  send({ cardId: 'details' });
  recipient.visible = () => false;
  expect(claim()).toEqual([]);
  expect(() => send({ cardId: 'details' })).toThrow();
  send();
  recipient.canShare = false;
  expect(claim()).toEqual([]);
  recipient.canShare = true;
  send();
  store.end('first');
  sessions.shift();
  expect(claim()).toEqual([]);
  expect(store.view('board', 'second').messages.map((m) => m.status)).toEqual(Array(4).fill('expired'));
});

test('queue and text bounds reject overflow and preserve oldest-first delivery', () => {
  const { send, claim } = fixture();
  expect(() => send({ message: ' '.repeat(12) })).toThrow();
  expect(() => send({ message: 'x'.repeat(2001) })).toThrow();
  const ids = Array.from({ length: 20 }, () => send({ message: 'x'.repeat(2000) }).id);
  expect(() => send()).toThrow('Inbox full');
  expect(claim().map((m) => m.id)).toEqual(ids.slice(0, 2));
});

test('sender and recipient each have their own 30-message budget, including acknowledged traffic', () => {
  const { store, peers, target, send, claim } = fixture();
  const third = peers('first')[1]!.id;
  const otherSend = () =>
    store.run('board', 'third', { action: 'send', target, requestId: crypto.randomUUID(), message: 'Check' });
  for (let i = 0; i < 15; i++) {
    send({ target: third });
    otherSend();
  }
  for (let i = 0; i < 15; i++) {
    for (const { id } of claim()) store.run('board', 'second', { action: 'mark', id });
    send();
  }
  expect(() => send({ target: third })).toThrow('rate limit');
  expect(otherSend).toThrow('rate limit');
});
