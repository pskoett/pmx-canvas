import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { isWorkCardState, WORK_CARD_STATES } from '../../shared/ax-kinds.js';
import { relationKind } from '../../shared/relations.js';
import { useNow } from '../canvas/use-now';
import { activeBoardId } from '../state/boards-store';
import { axSurfaceState, collapseExpandedNode, edges, expandNode, nodes } from '../state/canvas-store';
import { createNodeFromClient, requestOk } from '../state/intent-bridge';
import { relativeAge } from '../state/presence-store';
import { handoffPlan, pendingQuestions, sessionWorkItems, type WorkItemView } from '../state/session-store';
import { isBoxWorkbench, isHostedWorkbench, isReadOnlyBoard } from '../state/workbench-transport';
import { agentSessionsEnabled } from '../state/workspace-settings';
import type { CanvasNodeState } from '../types';

/** The iframe still owns the status columns. The return view reads the same board signals as the native cards. */
export function Workboard({ node, children }: { node: CanvasNodeState; children: ComponentChildren }) {
  const storageKey = `pmx:return:${activeBoardId.value}:${node.id}`;
  const [returning, setReturning] = useState(() => sessionStorage.getItem(storageKey) === '1');
  return (
    <div class="workboard-view">
      <nav aria-label="Workboard layout">
        {['Status columns', 'Return view'].map((label, i) => (
          <button
            type="button"
            key={label}
            aria-pressed={returning === !!i}
            onClick={() => {
              setReturning(!!i);
              sessionStorage.setItem(storageKey, String(i));
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      {returning ? <ReturnView /> : children}
    </div>
  );
}

function ReturnView() {
  const board = activeBoardId.value;
  const cards = nodes.value;
  const plans = [...cards.values()].filter(
    (n) =>
      n.type === 'status' &&
      isWorkCardState(n.data.workState) &&
      !n.data.workItemId &&
      !n.data.axStep &&
      n.data.workState !== 'done' &&
      n.data.workState !== 'cancelled',
  );
  const work = [...sessionWorkItems.value].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const results = work.filter((w) => w.status === 'done');
  const active = work.filter((w) => w.status !== 'done' && w.status !== 'cancelled');
  const questions = pendingQuestions.value;
  const now = useNow(60000);
  const writable = !isReadOnlyBoard() && !isHostedWorkbench() && !!board;
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const title = (n: CanvasNodeState) => String(n.data.title || n.id);
  const proof = (w: WorkItemView) => {
    const anchors = new Set(w.nodeIds);
    for (const n of cards.values())
      if (n.data.workItemId === w.id && n.data.workItemBoardId === board) anchors.add(n.id);
    return [...edges.value.values()].flatMap((edge) => {
      if (edge.toBoardId && edge.toBoardId !== board) return [];
      const incoming = anchors.has(edge.to) && (edge.kind === 'supports' || edge.kind === 'contradicts');
      const outgoing = anchors.has(edge.from) && relationKind(edge) === 'cites';
      const n = cards.get(incoming ? edge.from : outgoing ? edge.to : '');
      return n
        ? [
            <details key={edge.id}>
              <summary>
                ↗ {edge.kind === 'contradicts' ? 'Evidence against' : 'Evidence'} · {title(n)}
              </summary>
              <p>{edge.reason}</p>
              <button type="button" onClick={() => expandNode(n.id)}>
                Open card
              </button>
            </details>,
          ]
        : [];
    });
  };
  const save = async (write: () => Promise<{ ok: boolean }>) => {
    if (busy || !writable || board !== activeBoardId.peek()) return;
    setBusy(true);
    setError('');
    const result = await write();
    if (result.ok) setAdding(false);
    else setError('Could not save. Check the board and try again.');
    setBusy(false);
  };
  return (
    <div class="workboard-return" aria-label="Planning and activity">
      <header>
        <small>WORKBOARD / RETURN VIEW</small>
        <h2>Planning and activity</h2>
        <p>Plans stay on this board. Only an explicit send hands work to an agent.</p>
      </header>
      {!axSurfaceState.value && <p role="status">Task records unavailable. Showing authored cards only.</p>}
      <div class="workboard-grid">
        <div class="workboard-stack">
          <section>
            <h3>
              Needs your decision <small>{questions.length}</small>
            </h3>
            {questions.length === 0 && <p>No pending questions.</p>}
            {questions.map((q) => (
              <details key={q.id} class="workboard-attention">
                <summary>◇ {q.prompt}</summary>
                {writable && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const response = Object.fromEntries(new FormData(e.currentTarget));
                      void save(() =>
                        requestOk(
                          'answerWorkboardQuestion',
                          `/api/canvas/ax/elicitation/${encodeURIComponent(q.id)}/respond`,
                          {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ response, expectedBoardId: board, source: 'browser' }),
                          },
                        ),
                      );
                    }}
                  >
                    {(q.fields.length ? q.fields : ['Answer']).map((field) => (
                      <label key={field}>
                        {field}
                        <input required name={field} />
                      </label>
                    ))}
                    <button disabled={busy}>Record answer</button>
                  </form>
                )}
              </details>
            ))}
          </section>
          <section>
            <h3>
              Agent activity <small>{active.length} tasks</small>
            </h3>
            {!active.length && <p>No open tasks.</p>}
            {active.map((w) => {
              const s = WORK_CARD_STATES[w.status];
              const stale = w.status === 'in-progress' && now - Date.parse(w.updatedAt) > 30 * 60000;
              return (
                <article key={w.id}>
                  <small class="workboard-agent">↗ {w.agentId || 'Unattributed'} · read-only</small>
                  <h4>{w.title}</h4>
                  <p>{w.detail}</p>
                  <small class={stale || w.status === 'blocked' ? 'workboard-attention' : ''}>
                    {s.glyph} {s.label} · last report {relativeAge(w.updatedAt, now)}
                    {stale ? ' · current activity unknown' : ''}
                  </small>
                  {proof(w)}
                </article>
              );
            })}
          </section>
        </div>
        <div class="workboard-stack">
          <section>
            <h3>
              What came back <small>{results.length}</small>
            </h3>
            {results.length === 0 && <p>No returned results.</p>}
            {results.map((w) => {
              const links = proof(w);
              return (
                <article key={w.id}>
                  <small class="workboard-agent">✧ {w.agentId || 'Unattributed'} · returned</small>
                  <h4>{w.title}</h4>
                  <p>{w.detail}</p>
                  {links.length ? links : <small>No linked evidence.</small>}
                </article>
              );
            })}
          </section>
          <section>
            <h3>
              Planned work <small>{plans.length}</small>
            </h3>
            {!plans.length && <p>No open work cards.</p>}
            {plans.map((n) => (
              <details key={n.id}>
                <summary>○ {title(n)}</summary>
                <p>{String(n.data.detail || 'No detail added.')}</p>
                {writable && (agentSessionsEnabled.value || isBoxWorkbench()) && (
                  <button
                    type="button"
                    onClick={() => {
                      handoffPlan.value = {
                        id: n.id,
                        board,
                        revision: n.contentRevision ?? 0,
                        text: `${title(n)} (${n.id}): ${String(n.data.detail || 'Read this work card before starting.')}`,
                      };
                      collapseExpandedNode();
                    }}
                  >
                    Prepare handoff
                  </button>
                )}
                {writable && !agentSessionsEnabled.value && !isBoxWorkbench() && (
                  <small>Enable Agent sessions in workspace settings to prepare a handoff.</small>
                )}
              </details>
            ))}
            {writable &&
              (!adding ? (
                <button type="button" onClick={() => setAdding(true)}>
                  + Work card
                </button>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const data = new FormData(e.currentTarget);
                    const name = String(data.get('title')).trim();
                    if (name)
                      void save(() =>
                        createNodeFromClient({
                          type: 'status',
                          title: name,
                          data: { workState: 'todo', detail: String(data.get('detail')) },
                          expectedBoardId: board,
                        }),
                      );
                  }}
                >
                  <label>
                    Plan title
                    <input required name="title" />
                  </label>
                  <label>
                    Requested result
                    <input name="detail" />
                  </label>
                  <button disabled={busy}>Save plan</button>{' '}
                  <button type="button" disabled={busy} onClick={() => setAdding(false)}>
                    Cancel
                  </button>
                </form>
              ))}
          </section>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
