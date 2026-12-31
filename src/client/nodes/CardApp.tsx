import { useEffect, useRef, useState } from 'preact/hooks';
import type { AppCommand, AppView, CardApp } from '../../shared/card-app.js';
import { requestJson } from '../state/intent-bridge';
import { isBoxWorkbench, isHostedWorkbench } from '../state/workbench-transport';
import { handoffPlan } from '../state/session-store';
import { agentSessionsEnabled } from '../state/workspace-settings';
import { edges, nodes } from '../state/canvas-store';
import { isLocalSharedCard } from '../../shared/canvas-node-kind.js';

// Derive only from this viewer's projection. No source text becomes part of the saved card.
export function LinkedDigest({ card, prompt }: { card: string; prompt: string }) {
  const ids = new Set([...edges.value.values()].filter((e) => e.from === card && !e.toBoardId).map((e) => e.to));
  const sources = [...nodes.value.values()].filter(
    (n) => ids.has(n.id) && isLocalSharedCard(n) && (n.type === 'markdown' || n.type === 'status'),
  );
  return (
    <section style={{ padding: 20, height: '100%', overflow: 'auto', fontSize: 14 }}>
      <small>Live · {sources.length} linked notes and tasks</small>
      <h3>{prompt}</h3>
      {!sources.length && <p>Connect this card to a note or task.</p>}
      {sources.map((n) => (
        <div key={n.id}>
          <strong>
            {String(n.data.title || n.id)} · rev {n.contentRevision ?? 0}
          </strong>
          <p style={{ whiteSpace: 'pre-wrap' }}>
            {String(n.type === 'status' ? `${n.data.workState}: ${n.data.detail ?? ''}` : (n.data.content ?? '')).slice(
              0,
              500,
            )}
          </p>
        </div>
      ))}
    </section>
  );
}

export function AppControls({
  spec,
  board,
  card,
  revision,
}: {
  spec: CardApp;
  board: string;
  card: string;
  revision: number;
}) {
  const [state, setState] = useState<AppView>();
  const [notice, setNotice] = useState('Connecting…');
  const [unsaved, setUnsaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const generation = useRef(0);
  const box = isBoxWorkbench();
  const endpoint = box ? `/shared/card-app?${new URLSearchParams({ board })}` : '/api/canvas/card-app';
  async function sync(change?: AppCommand['change']) {
    // A queued watch can run before Preact cleans up the previous effect.
    // Never let it supersede a write acknowledgement.
    if (writing.current) return;
    writing.current = !!change;
    const stamp = ++generation.current;
    const command = { card, revision, change };
    const result = await requestJson<AppView | null>('Card app', endpoint, null, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(box ? command : { targetBoardId: board, command }),
    });
    if (stamp !== generation.current) return;
    writing.current = false;
    if (change) setUnsaved(!result?.ok);
    if (!result?.ok) {
      setState(undefined);
      setNotice('Reconnecting…');
      return;
    }
    setState(result);
    setNotice('');
  }
  useEffect(() => {
    if (saving) return;
    let timer: number;
    let live = true;
    const watch = async () => {
      await sync();
      if (live) timer = window.setTimeout(watch, 1500);
    };
    void watch();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [saving]);
  const roam = document.documentElement.hasAttribute('data-roam-send');
  const button = {
    display: 'block',
    margin: '8px 0',
    padding: '8px 14px',
    borderRadius: 20,
    color: 'inherit',
    background: 'transparent',
    border: '1px solid var(--c-line)',
  };
  function controls(state: AppView) {
    const { writable } = state;
    async function change(value: number | 'reveal') {
      if (!writable || saving) return;
      setSaving(true);
      await sync({ value, expected: state.revision });
      setSaving(false);
    }
    return (
      <div>
        <small style={{ opacity: 0.76 }}>
          {
            {
              shared: 'Shared',
              personal: 'Only you',
              sealed: state.revealed ? 'Revealed' : 'Sealed',
              poll: 'Public totals',
            }[spec.scope]
          }
          {` · ${state.online} online`}
          {['poll', 'sealed'].includes(spec.scope) && ` · ${state.count} response${state.count === 1 ? '' : 's'}`}
        </small>
        <h3>{spec.prompt}</h3>
        {spec.options ? (
          spec.options.map((label, i) => (
            <button
              type="button"
              style={{ ...button, ...(state.value === i ? { fontWeight: 700, borderColor: 'currentColor' } : {}) }}
              key={i}
              disabled={!writable || saving}
              aria-pressed={state.value === i}
              onClick={() => change(i)}
            >
              {state.value === i ? '✓ ' : ''}
              {label}
              {state.totals ? ` · ${state.totals[i]}` : ''}
            </button>
          ))
        ) : (
          <label>
            <input
              type="range"
              min="0"
              max={spec.max}
              style={{ maxWidth: '60%' }}
              disabled={!writable || saving}
              value={state.value ?? 0}
              aria-label={spec.prompt}
              onChange={(e) => change(Number(e.currentTarget.value))}
            />{' '}
            {state.value ?? 'Unset'} / {spec.max}
          </label>
        )}
        {state.history.length > 0 && <p>Previous: {state.history.map((n) => spec.options?.[n] ?? n).join(', ')}</p>}
        {state.totals && !spec.options && (
          <p>{state.totals.flatMap((n, i) => (n ? [`${i}: ${n}`] : [])).join(' · ')}</p>
        )}
        {spec.scope === 'sealed' && state.facilitator && writable && (
          <button type="button" style={button} disabled={saving} onClick={() => change('reveal')}>
            Reveal totals
          </button>
        )}
      </div>
    );
  }
  return (
    <section
      data-card-app=""
      style={{ padding: 20, height: '100%', overflow: 'auto', fontSize: 14 }}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => {
        const card = e.currentTarget;
        if (e.ctrlKey || e.metaKey) return;
        if ((e.deltaY && card.scrollHeight > card.clientHeight) || (e.deltaX && card.scrollWidth > card.clientWidth)) {
          e.stopPropagation();
        }
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {unsaved && <p role="alert">Not saved. Check the latest values and try again.</p>}
      {notice && <p role="status">{notice}</p>}
      {state && (
        <>
          {controls(state)}
          {(roam || (!isHostedWorkbench() && (box || agentSessionsEnabled.value))) && (
            <button
              type="button"
              style={button}
              disabled={saving || (!roam && !!handoffPlan.value)}
              onClick={() => {
                if (roam) window.parent.postMessage({ reviewApp: { card, revision } }, '*');
                else
                  handoffPlan.value = {
                    id: card,
                    board,
                    revision,
                    text: `Review card ${card} · shared data: ${state.report}`,
                  };
              }}
            >
              Review with agent
            </button>
          )}
          {state.versions.length > 1 && <p>Versions used: {state.versions.join(', ')}</p>}
          <details>
            <summary>Reuse without answers</summary>
            <p>Copy this definition into a new HTML card.</p>
            <textarea
              aria-label="App definition"
              readOnly
              style={{ width: '100%' }}
              onFocus={(e) => e.currentTarget.select()}
              value={`<script type="application/pmx+json">${JSON.stringify(spec)}</script>`}
            />
          </details>
        </>
      )}
    </section>
  );
}
