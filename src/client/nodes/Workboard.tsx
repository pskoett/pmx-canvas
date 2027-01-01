import { useEffect, useState } from 'preact/hooks';
import { isWorkCardState, WORK_CARD_STATES } from '../../shared/ax-kinds.js';
import { relationKind } from '../../shared/relations.js';
import { useNow } from '../canvas/use-now';
import { activeBoardId } from '../state/boards-store';
import { axSurfaceState, collapseExpandedNode, edges, expandNode, nodes } from '../state/canvas-store';
import { createNodeFromClient, hasBoardChat, requestOk } from '../state/intent-bridge';
import { desktop } from '../../shared/desktop.js';
import { relativeAge } from '../state/presence-store';
import {
  createOverviewDraft,
  handoffPlan,
  overviewDrafts,
  pausedHandoffs,
  pendingQuestions,
  sessionWorkItems,
  type WorkItemView,
} from '../state/session-store';
import { isBoxWorkbench, isHostedWorkbench, isReadOnlyBoard } from '../state/workbench-transport';
import { agentSessionsEnabled } from '../state/workspace-settings';
import type { CanvasNodeState } from '../types';

export function WorkOverview({ nodeId }: { nodeId: string }) {
  const [guide, setGuide] = useState(false);
  const key = JSON.stringify([activeBoardId.value, nodeId]);
  const draft = overviewDrafts.get(key) ?? createOverviewDraft();
  overviewDrafts.set(key, draft);
  return (
    <div class="workboard-view">
      {guide && (
        <section class="workboard-guide" aria-label="How to use Overview">
          <h3>From plan to result</h3>
          <ol>
            <li>
              <strong>Plan.</strong> In Overview, choose <b>New plan</b>. Enter “Check drawing over a card” and request
              a recording. <b>Save plan</b> only saves the card.
            </li>
            <li>
              <strong>Send when ready.</strong> Beside the plan under <b>Planned work</b>, choose <b>Review handoff</b>.
              Review the draft, choose a connected agent, then press <b>Send to</b> that agent. Without a connected
              agent, leave it as a plan.
            </li>
            <li>
              <strong>Follow up.</strong> Read <b>Agent activity</b>. If a question appears in{' '}
              <b>Needs your decision</b>, open it and choose <b>Record answer</b> after answering.
            </li>
            <li>
              <strong>Check the result.</strong> Under <b>What came back</b>, open the evidence beside the result. For a
              drawing check, start with <b>Video proof</b>.
            </li>
          </ol>
        </section>
      )}
      <Overview key={key} draft={draft} guide={guide} toggleGuide={() => setGuide(!guide)} />
    </div>
  );
}

function Overview({
  draft,
  guide,
  toggleGuide,
}: {
  draft: ReturnType<typeof createOverviewDraft>;
  guide: boolean;
  toggleGuide: () => void;
}) {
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
  const active = work
    .filter((w) => w.status !== 'done' && w.status !== 'cancelled')
    .sort((a, b) => Number(b.status === 'blocked') - Number(a.status === 'blocked'));
  const questions = pendingQuestions.value;
  const now = useNow(60000);
  const writable = !isReadOnlyBoard() && !isHostedWorkbench() && !!board;
  const adding = draft.plan.value;
  const setAdding = (plan: typeof adding) => {
    draft.plan.value = plan;
  };
  const busy = draft.busy.value;
  const error = draft.error.value;
  const answers = draft.answers.value;
  const editAnswer = (id: string, field: string, value: string) => {
    const next = new Map(draft.answers.peek());
    next.set(id, { open: true, fields: { ...next.get(id)?.fields, [field]: value } });
    draft.answers.value = next;
  };
  useEffect(() => {
    if (!questions) return;
    const current = draft.answers.peek();
    const pending = new Set(questions.map((q) => q.id));
    const remaining = new Map([...current].filter(([id]) => pending.has(id)));
    if (remaining.size !== current.size) draft.answers.value = remaining;
  }, [draft, questions]);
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
      if (!n) return [];
      return [
        <span key={edge.id}>
          <button type="button" class="workboard-proof" onClick={() => expandNode(n.id)}>
            ↗ {edge.kind === 'contradicts' ? 'Evidence against · ' : ''}
            {title(n)}
          </button>
          {edge.reason && n.data.htmlPrimitive !== 'verification' && (
            <small class="workboard-scope">{edge.reason}</small>
          )}
        </span>,
      ];
    });
  };
  const save = async (write: () => Promise<{ ok: boolean }>) => {
    if (draft.busy.peek() || !writable || board !== activeBoardId.peek()) return;
    draft.busy.value = true;
    draft.error.value = '';
    const result = await write();
    if (!result.ok) draft.error.value = 'Could not save. Check the board and try again.';
    draft.busy.value = false;
    return result.ok;
  };
  return (
    <div class="workboard-return" aria-label="Planning and activity">
      <header>
        <h2>Plan &amp; activity</h2>
        <button type="button" aria-expanded={guide} onClick={toggleGuide}>
          {guide ? 'Close help' : 'Help'}
        </button>
        {writable && !adding && (
          <button type="button" onClick={() => setAdding({ title: '', detail: '' })}>
            + New plan
          </button>
        )}
      </header>
      {adding && writable && (
        <form
          class="workboard-plan-form"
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
              ).then((saved) => {
                if (saved) setAdding(null);
              });
          }}
        >
          <label>
            Plan title
            <input
              required
              disabled={busy}
              name="title"
              value={adding.title}
              onInput={(e) => setAdding({ ...adding, title: e.currentTarget.value })}
            />
          </label>
          <label>
            Requested result
            <input
              disabled={busy}
              name="detail"
              value={adding.detail}
              onInput={(e) => setAdding({ ...adding, detail: e.currentTarget.value })}
            />
          </label>
          <p>Saving creates a work card. No agent starts or receives a message.</p>
          <button disabled={busy}>Save plan</button>{' '}
          <button type="button" disabled={busy} onClick={() => setAdding(null)}>
            Cancel
          </button>
        </form>
      )}
      {!axSurfaceState.value && <p role="status">Task records unavailable. Showing authored cards only.</p>}
      <div class="workboard-grid">
        <div class="workboard-stack">
          <section>
            <h3>
              Needs your decision <small>{questions?.length}</small>
            </h3>
            {questions?.length === 0 && <p>No pending questions.</p>}
            {questions?.map((q) => (
              <details
                key={q.id}
                class="workboard-attention"
                open={answers.get(q.id)?.open ?? false}
                onToggle={(e) => {
                  const open = e.currentTarget.open;
                  const next = new Map(draft.answers.peek());
                  if (!e.currentTarget.isConnected || open === !!next.get(q.id)?.open) return;
                  next.set(q.id, { open, fields: next.get(q.id)?.fields ?? {} });
                  draft.answers.value = next;
                }}
              >
                <summary>
                  ◇ {q.prompt}
                  <small class="workboard-asker">
                    Asked by{' '}
                    {q.requestedBy?.displayName ||
                      q.requestedBy?.agentId ||
                      (q.requestedBy?.actor === 'agent'
                        ? `an agent (${q.requestedBy.source})`
                        : q.requestedBy?.actor || 'unknown')}
                  </small>
                  {writable && <span class="workboard-answer">Answer question ›</span>}
                </summary>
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
                      ).then((saved) => {
                        if (!saved) return;
                        const next = new Map(draft.answers.peek());
                        next.delete(q.id);
                        draft.answers.value = next;
                      });
                    }}
                  >
                    {q.choices ? (
                      <fieldset disabled={busy}>
                        <legend>{q.fields[0] ?? 'Answer'}</legend>
                        {q.choices.map((choice) => (
                          <label key={choice}>
                            <input
                              type="radio"
                              required
                              name={q.fields[0] ?? 'Answer'}
                              value={choice}
                              checked={answers.get(q.id)?.fields[q.fields[0] ?? 'Answer'] === choice}
                              onChange={() => editAnswer(q.id, q.fields[0] ?? 'Answer', choice)}
                            />
                            {choice}
                          </label>
                        ))}
                      </fieldset>
                    ) : (
                      (q.fields.length ? q.fields : ['Answer']).map((field) => (
                        <label key={field}>
                          {field}
                          <input
                            required
                            disabled={busy}
                            name={field}
                            value={answers.get(q.id)?.fields[field] ?? ''}
                            onInput={(e) => editAnswer(q.id, field, e.currentTarget.value)}
                          />
                        </label>
                      ))
                    )}
                    <small>
                      Records the answer on this board. Agents waiting for it can read it. No inbox message is sent.
                    </small>
                    <button
                      disabled={
                        busy ||
                        (!!q.choices && !q.choices.includes(answers.get(q.id)?.fields[q.fields[0] ?? 'Answer'] ?? ''))
                      }
                    >
                      Record answer
                    </button>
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
                  <small class={stale || w.status === 'blocked' ? 'workboard-attention' : ''}>
                    {s.glyph} {stale ? 'Stale report' : s.label}
                  </small>
                  {' · '}
                  <small class="workboard-agent">{w.agentId || 'Unattributed'}</small>
                  {' · '}
                  <small>
                    last report {relativeAge(w.updatedAt, now)}
                    {stale ? ', current activity unknown' : ''}
                  </small>
                  <h4>{w.title}</h4>
                  <p>{w.detail}</p>
                  {w.status === 'blocked' && writable && !adding && (
                    <button
                      class="workboard-fix"
                      type="button"
                      onClick={() => {
                        setAdding({
                          title: `Resolve: ${w.title}`,
                          detail: `${w.detail ? `${w.detail} ` : ''}Return evidence that the blocker is resolved.`,
                        });
                      }}
                    >
                      Plan a fix
                    </button>
                  )}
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
            <small>
              {writable && !agentSessionsEnabled.value && !isBoxWorkbench() && !hasBoardChat()
                ? 'Turn on Show session tools in Settings → Agent controls to prepare a handoff.'
                : 'Saving a plan sends nothing.'}
            </small>
            {!plans.length && <p>No open work cards.</p>}
            {plans.map((n) => (
              <article class="workboard-plan" key={n.id}>
                <details>
                  <summary>{title(n)}</summary>
                  <p>{String(n.data.detail || 'No detail added.')}</p>
                </details>
                {writable && (agentSessionsEnabled.value || isBoxWorkbench() || hasBoardChat()) && (
                  <button
                    type="button"
                    disabled={!!handoffPlan.value}
                    onClick={() => {
                      const drafts = new Map(pausedHandoffs.peek());
                      const saved = drafts.get(n.id);
                      if (drafts.delete(n.id)) pausedHandoffs.value = drafts;
                      handoffPlan.value = saved ?? {
                        id: n.id,
                        audience: desktop().audience,
                        board,
                        revision: n.contentRevision ?? 0,
                        text: n.data.detail ? `${title(n)}: ${String(n.data.detail)}` : title(n),
                      };
                      collapseExpandedNode();
                    }}
                  >
                    {pausedHandoffs.value.has(n.id) ? 'Resume draft' : 'Review handoff'}
                  </button>
                )}
              </article>
            ))}
          </section>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
