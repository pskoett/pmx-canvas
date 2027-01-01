import { useEffect, useState } from 'preact/hooks';
import { writerInitial } from '../state/presence-store';

export function BoardViewers({ board, self }: { board: string; self: string }) {
  const [peers, setPeers] = useState<string[]>([]);
  useEffect(() => {
    const url = new URL('/api/canvas/board-viewers', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('board', board);
    const account = document.documentElement.dataset.workbenchAccount;
    if (account) url.searchParams.set('account', account);
    let ws: WebSocket;
    let retry: ReturnType<typeof setTimeout>;
    let delay = 1000;
    function connect() {
      ws = new WebSocket(url);
      ws.onopen = () => ws.send('here');
      ws.onmessage = (event) => {
        delay = 1000;
        setPeers(JSON.parse(event.data));
      };
      ws.onclose = () => {
        setPeers([]);
        retry = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 30000);
      };
    }
    connect();
    return () => {
      clearTimeout(retry);
      ws.onopen = ws.onclose = ws.onmessage = null;
      ws.close();
    };
  }, [board]);
  if (!peers.length) return null;
  const total = peers.length + 1;
  const face = (name: string, index: number) => (
    <span class={`viewer-face tint-${index % 3}`}>{writerInitial(name)}</span>
  );
  return (
    <>
      <button
        type="button"
        class="viewer-stack"
        aria-label={`Here now: ${total} people, including you`}
        popovertarget="here-now"
      >
        {peers.slice(0, 2).map(face)}
        {peers.length > 2 && <span class="viewer-face overflow wide">+{peers.length - 2}</span>}
        {peers.length > 1 && <span class="viewer-face overflow narrow">+{peers.length - 1}</span>}
      </button>
      <section id="here-now" aria-label="Here now" popover="auto" class="toolbar-menu">
        <header>
          Here now <small>{total} people</small>
        </header>
        <ul aria-label="People on this board" tabIndex={0}>
          <li>
            {face(self, -1)}
            <span>{self}</span>
            <small>You</small>
          </li>
          {peers.map((name, i) => (
            <li key={i}>
              {face(name, i)}
              <span>{name}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
