import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, mock, test } from 'bun:test';
import { connectSSE, EVENT_HANDLERS } from '../../src/client/state/sse-bridge.ts';
import { stopHumanPresence } from '../../src/client/state/human-store.ts';
import { packageStatus, reloadAvailable } from '../../src/client/state/version.ts';

let reload: ReturnType<typeof mock>;
const originalEventSource = globalThis.EventSource;

// `connected` kicks off the connect-time requests (viewport report, presence,
// AX snapshot); stub fetch so happy-dom does not hit a real socket.
const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async () =>
    new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

function connected(version?: unknown): void {
  EVENT_HANDLERS.connected({ sessionId: 's1', ...(version !== undefined ? { version } : {}) });
}

beforeEach(() => {
  (window as unknown as { happyDOM: { setURL(next: string): void } }).happyDOM.setURL(
    'http://localhost:3000/workbench',
  );
  reload = mock(() => {});
  Object.defineProperty(window.location, 'reload', { configurable: true, value: reload });
});

afterEach(() => {
  stopHumanPresence();
  jest.useRealTimers();
  globalThis.EventSource = originalEventSource;
  (window as unknown as { happyDOM: { setURL(next: string): void } }).happyDOM.setURL(
    'http://localhost:3000/workbench',
  );
  delete window.__PMX_BOOT_SERVER_VERSION;
  delete window.__PMX_BOOT_BUNDLE_STAMP;
  reloadAvailable.value = false;
});

test('only newer stable versions give an install target', () => {
  expect(packageStatus('0.9.11', '0.10.0').update).toBe('0.10.0');
  for (const latest of ['0.9.11', '0.9.9', '1.0.0-beta', 'unknown', '1.0.0; echo', null]) {
    expect(packageStatus('0.9.11', latest).update).toBeUndefined();
  }
});

describe('stale-SPA reload guard', () => {
  test('keeps the tab open across repeated upgrade frames', () => {
    window.__PMX_BOOT_SERVER_VERSION = '0.4.5';
    connected('0.4.6');
    connected('0.4.6');
    expect(reloadAvailable.value).toBe(true);
    window.__PMX_BOOT_BUNDLE_STAMP = 'original';
    EVENT_HANDLERS.connected({ version: '0.4.5', bundleStamp: 'original' });
    expect(reloadAvailable.value).toBe(false);
    EVENT_HANDLERS.connected({ version: '0.4.5', bundleStamp: 'rebuilt' });
    expect(reloadAvailable.value).toBe(true);
    expect(reload).not.toHaveBeenCalled();
  });

  test('does not reload when versions match or context is incomplete', () => {
    window.__PMX_BOOT_SERVER_VERSION = '0.4.5';
    connected('0.4.5');
    connected('unknown');
    connected();
    delete window.__PMX_BOOT_SERVER_VERSION;
    connected('0.4.6'); // no boot stamp (pre-upgrade HTML) → never guess
    expect(reloadAvailable.value).toBe(false);
    expect(reload).toHaveBeenCalledTimes(0);
  });
});

test.each(['sse', 'poll'])('disconnecting %s stops connected human-presence writes', (transport) => {
  jest.useFakeTimers();
  (window as unknown as { happyDOM: { setURL(next: string): void } }).happyDOM.setURL(
    `http://localhost:3000/workbench?transport=${transport}`,
  );
  globalThis.EventSource = class extends EventTarget {
    close() {}
  } as unknown as typeof EventSource;
  const writes: unknown[] = [];
  globalThis.fetch = ((url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) === '/api/canvas/human-presence' && init?.method === 'POST') {
      writes.push(JSON.parse(String(init.body)));
      return Promise.resolve(Response.json({ ok: true }));
    }
    return new Promise<Response>(() => {});
  }) as typeof fetch;
  const disconnect = connectSSE();
  try {
    connected('test');
    expect(writes).toHaveLength(1);
    jest.advanceTimersByTime(3000);
    expect(writes).toHaveLength(2);
    disconnect();
    jest.advanceTimersByTime(6000);
    expect(writes).toHaveLength(2);
  } finally {
    disconnect();
  }
});
