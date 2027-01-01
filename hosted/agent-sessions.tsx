import { useEffect, useRef, useState } from 'preact/hooks';
import { workbenchFetch } from '../src/client/state/workbench-transport.js';

export type Row = {
  sessionId: string;
  provider: string;
  starterLabel: string;
  starterKey?: string;
  ownerLabel?: string;
  mine: boolean;
  state: string;
  createdAt: number;
  activity: 'edit' | 'read' | 'comment' | 'delete' | null;
  focusTitle: string | null;
  canEnd: boolean;
  canSteer: boolean;
  deliveryMode?: 'listening' | 'cooperative';
  visibleTouches: { node: string; kind: string; title: string }[];
  instruction?: string;
  handoff?: { prompt: string; url?: string };
  steering?: { queued: number; claimed: number; received: number; latest: Instruction[] };
  messages?: { mode: Mode; canShare: boolean; messages: PeerMessage[] };
};
type Instruction = { id: string; message: string; state: 'waiting' | 'claimed' | 'received' };
type Mode = 'off' | 'own' | 'shared';
type Peer = { label: string; starterLabel?: string };
type PeerMessage = {
  id: string;
  from: Peer;
  to: Peer;
  message: string;
  cardTitle?: string;
  createdAt: number;
  status: 'queued' | 'received' | 'expired';
};
export type PanelActions = {
  board: string;
  boardName: string;
  busy: boolean;
  run: (action: () => Promise<void>) => Promise<void>;
  say: (message: string) => void;
  setRows: (update: (rows: Row[]) => Row[]) => void;
};

const doing = { read: 'Reading', edit: 'Editing', comment: 'Commenting', delete: 'Deleting' };
export const isPast = (r: Row) => ['ended', 'expired', 'revoked'].includes(r.state);
export const label = (r: Row) =>
  r.state === 'connected'
    ? r.deliveryMode === 'listening'
      ? 'Listening'
      : r.activity
        ? doing[r.activity]
        : 'Connected'
    : ({ waiting: 'Waiting to start', idle: 'Idle', ended: 'Ended', expired: 'Expired', revoked: 'Access revoked' }[
        r.state
      ] ?? r.state);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
// Another person's agent carries its starter.
const peer = (p: Peer) => `${p.label}${p.starterLabel ? ` (${p.starterLabel})` : ''}`;
const audience: Record<Mode, string> = {
  off: 'Off. Other agents cannot message this agent.',
  own: 'Your other agents on this board can message it. Only you and those agents can read the exchange.',
  shared: 'Both editors must opt in. Only the two agents and the people who started them can see each exchange.',
};

/** What a person gives their agent's client, in an open or a new conversation, so it reads what is waiting. */
export const followUpPrompt = (board: string) =>
  `Open my PMX Canvas board ${location.origin}/?${new URLSearchParams({ board })} and check it for my messages. Reuse this conversation's session on that board. In a new conversation, call canvas_get_layout with the board ID and a fresh threadKey UUID. Use the returned sessionId to claim canvas_steering, carry out what is waiting within scope and mark each one.`;

export async function request<T>(url: string, body?: object): Promise<T> {
  const res = await workbenchFetch(url, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json', 'X-PMX-Workbench': '1' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 409 && (url === '/agent/sessions' || url === '/agent/sessions/end'))
    throw Error((await res.json()).error);
  if (!res.ok)
    throw Error(
      res.status === 403
        ? 'Access changed. Reopen the board to check your permissions.'
        : `Request unavailable (${res.status}).`,
    );
  return res.json();
}

/** One entry per person and agent, the viewer's own first. Ended sessions are receipts, not agents. */
export function groupAgents(rows: Row[]) {
  const agents = new Map<string, Row[]>();
  for (const r of rows)
    if (!isPast(r)) {
      const key = JSON.stringify([r.provider, r.mine, r.starterKey ?? r.starterLabel]);
      agents.set(key, [...(agents.get(key) ?? []), r]);
    }
  return [...agents].sort(([, [a]], [, [b]]) => Number(b!.mine) - Number(a!.mine));
}

const clock = (at: number) =>
  new Date(at).toLocaleString([], {
    ...(new Date(at).toDateString() !== new Date().toDateString() && { month: 'short', day: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  });
const title = (r: Row) => r.instruction || `Opened from ${r.provider}, no task recorded`;
function where(r: Row) {
  if (r.state === 'waiting') return `Waiting to start · created ${clock(r.createdAt)}`;
  const last = r.visibleTouches[0]?.title;
  const now =
    r.deliveryMode !== 'listening' && r.activity && r.focusTitle
      ? `${label(r)} ${r.focusTitle}`
      : `${label(r)}${last ? ` · last on ${last}` : ''}`;
  return `${now} · started ${clock(r.createdAt)}`;
}
const unreadOf = (r: Row) => (r.steering?.latest ?? []).filter((m) => m.state === 'waiting');
/** "End 2 sessions and cancel 1 task and 1 message" */
function verb(hit: Row[]) {
  const tasks = hit.filter((r) => r.state === 'waiting').length;
  const sessions = hit.length - tasks;
  const messages = hit.flatMap(unreadOf).length;
  const cancel = [tasks && plural(tasks, 'task'), messages && plural(messages, 'message')]
    .filter(Boolean)
    .join(' and ');
  return [sessions && `End ${plural(sessions, 'session')}`, cancel && `${sessions ? 'cancel' : 'Cancel'} ${cancel}`]
    .filter(Boolean)
    .join(' and ');
}
function effect(r: Row) {
  if (r.state === 'waiting') return 'Will not start. Its handoff stops working.';
  const cut =
    r.activity && r.activity !== 'read'
      ? `Stops while ${doing[r.activity].toLowerCase()}${r.focusTitle ? ` ${r.focusTitle}` : ''}. `
      : '';
  return `${cut}Closes on this board. Edits already made stay.`;
}

export function AgentRow(
  props: PanelActions & { sessions: Row[]; others: Row[]; open: boolean; onToggle: () => void },
) {
  const { sessions, others, open, busy, run, say } = props;
  const [hit, setPreview] = useState<Row[]>([]);
  const root = useRef<HTMLElement>(null);
  const r =
    sessions.find((x) => x.deliveryMode === 'listening') ??
    sessions.find((x) => x.activity) ??
    sessions.find((x) => x.state === 'connected') ??
    sessions.find((x) => x.state === 'idle') ??
    sessions[0]!;
  const tasks = sessions.filter((x) => x.state === 'waiting');
  const live = sessions.filter((x) => x.state !== 'waiting');
  const unread = sessions.flatMap(unreadOf).length;
  // Keep the exact preview stable across polls. The server checks it before closing anything.
  useEffect(() => {
    if (open) root.current?.scrollIntoView({ block: 'nearest' });
    else setPreview([]);
  }, [open]);
  const choose = (rows: Row[], focus: string) => {
    say('');
    setPreview(rows);
    requestAnimationFrame(() => {
      const target = root.current?.querySelector<HTMLElement>(focus);
      target?.focus({ preventScroll: true });
      (rows.length ? target?.parentElement : target)?.scrollIntoView({ block: 'nearest' });
    });
  };
  const back = () => choose([], hit.length > 1 ? '[data-end=all]' : `[data-end="${hit[0]?.sessionId}"]`);
  const end = () =>
    void run(async () => {
      const { sessionCount, taskCount, messageCount } = await request<{
        sessionCount: number;
        taskCount: number;
        messageCount: number;
      }>('/agent/sessions/end', {
        boardId: props.board,
        provider: r.provider,
        sessions: hit.map((x) => ({ sessionId: x.sessionId, state: x.state, unread: unreadOf(x).map((m) => m.id) })),
      }).finally(() => {
        setPreview([]);
        requestAnimationFrame(() => document.querySelector<HTMLElement>('.task-note')?.focus());
      });
      const ended = new Set(hit.map((x) => x.sessionId));
      props.setRows((rows) => rows.map((x) => (ended.has(x.sessionId) ? { ...x, state: 'ended' } : x)));
      say(
        `${[sessionCount && `${plural(sessionCount, 'session')} ended`, taskCount && `${plural(taskCount, 'task')} cancelled`, messageCount && `${plural(messageCount, 'message')} cancelled`].filter(Boolean).join(', ')}. Your ${r.provider} connection still works.`,
      );
    });
  return (
    <article class="task-row" ref={root}>
      <div class="task-byline">
        <b>{r.provider}</b>
        <span class="task-state">✦ {label(r)}</span>
      </div>
      <small>Started by {r.starterLabel}</small>
      {r.mine && !open && (tasks.length > 0 || unread > 0) && (
        <small class="task-waiting">
          {[
            tasks.length > 0 && `${tasks.length === 1 ? 'A task has' : `${tasks.length} tasks have`} not started yet.`,
            unread > 0 && `${unread === 1 ? 'A message has' : `${unread} messages have`} not been read yet.`,
          ]
            .filter(Boolean)
            .join(' ')}
        </small>
      )}
      <button type="button" class="agent-toggle" aria-expanded={open} onClick={props.onToggle}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span> {r.mine ? 'Details and End' : 'Details'}
      </button>
      {open &&
        (!r.mine ? (
          <div class="agent-details">
            <b>{plural(live.length || sessions.length, live.length ? 'session' : 'task')} on this board</b>
            <small>Only {r.starterLabel} can see its tasks or end it.</small>
          </div>
        ) : hit.length ? (
          <EndPreview
            {...{ hit, others, busy, end, back }}
            left={sessions.filter((x) => !hit.some((y) => y.sessionId === x.sessionId))}
            boardName={props.boardName}
          />
        ) : (
          <div class="agent-details">
            <b>
              {[
                live.length && `${plural(live.length, 'session')} on this board`,
                tasks.length && `${plural(tasks.length, 'task')} waiting to start`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </b>
            <ul>
              {sessions.map((x) => (
                <li key={x.sessionId}>
                  <div>
                    <span>{title(x)}</span>
                    <small>{where(x)}</small>
                    <Instructions row={x} />
                  </div>
                  {x.canEnd && (
                    <button
                      type="button"
                      disabled={busy}
                      data-end={x.sessionId}
                      aria-label={`${x.state === 'waiting' ? 'Cancel' : 'End'}: ${title(x)}`}
                      onClick={() => choose([x], '.agent-preview b')}
                    >
                      {x.state === 'waiting' ? 'Cancel…' : 'End…'}
                    </button>
                  )}
                  {x.handoff && <Handoff row={x} {...props} />}
                </li>
              ))}
            </ul>
            {live.length > 0 && r.deliveryMode !== 'listening' && (
              <div class="agent-follow-up">
                <small>
                  Paste this prompt into your current {r.provider} chat to listen until End. Waiting can use agent
                  turns.
                </small>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await navigator.clipboard.writeText(
                        `Listen for my steering on ${location.origin}/?${new URLSearchParams({ board: props.board })} in this conversation's existing session. If you don't have that session, stop. Call canvas_steering with action claim, that sessionId and timeoutMs 45000. Handle each instruction within the original scope and mark its ID. Repeat after handling messages or an empty result until I stop you or end the session. Stop on cancellation, error or lost access. Do not reopen the session.`,
                      );
                      say(`Prompt copied. Paste it into ${r.provider}.`);
                    })
                  }
                >
                  Copy listening prompt
                </button>
              </div>
            )}
            {unread > 0 && <FollowUp {...props} provider={r.provider} idle={r.state === 'idle'} />}
            {sessions.filter((x) => x.canEnd).length > 1 && (
              <button
                type="button"
                disabled={busy}
                data-end="all"
                onClick={() =>
                  choose(
                    sessions.filter((x) => x.canEnd),
                    '.agent-preview b',
                  )
                }
              >
                End all…
              </button>
            )}
            <AgentMessages {...props} />
          </div>
        ))}
    </article>
  );
}

function Instructions({ row }: { row: Row }) {
  const latest = row.steering?.latest ?? [];
  const shown = [
    ...latest.filter((m) => m.state !== 'received'),
    ...latest.filter((m) => m.state === 'received').slice(0, 1),
  ];
  const says = { waiting: 'Queued', claimed: 'Picked up, not confirmed', received: 'Received' };
  return (
    <>
      {shown.map((m) => (
        <small key={m.id} class={m.state === 'waiting' ? 'task-waiting' : undefined}>
          {says[m.state]}: “{m.message}”
        </small>
      ))}
    </>
  );
}

/** No hosted client can be woken from here, so say what gets a waiting message read. */
function FollowUp({ board, busy, run, say, provider, idle }: PanelActions & { provider: string; idle: boolean }) {
  return (
    <div class="agent-follow-up">
      <small>
        {idle
          ? `${provider} is idle. Resume the agent to pick this up. Paste this prompt into its conversation or a new one.`
          : `For a one-time check, paste this prompt into ${provider}.`}
      </small>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await navigator.clipboard.writeText(followUpPrompt(board));
            say(`Prompt copied. Paste it into ${provider}.`);
          })
        }
      >
        Copy prompt
      </button>
    </div>
  );
}

function Handoff({ row, busy, run, say }: PanelActions & { row: Row }) {
  const { url, prompt } = row.handoff!;
  return (
    <div class="agent-follow-up">
      <small>
        {url ? `Send the prepared prompt in ${row.provider}` : `Paste the handoff into ${row.provider}`} to start this
        task. It stops working 15 minutes after you created it.
      </small>
      <span class="task-links">
        {url && (
          <a class="task-action" href={url} target="_blank" rel="noreferrer">
            Open {row.provider} ↗
          </a>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await navigator.clipboard.writeText(prompt);
              say('Handoff copied.');
            })
          }
        >
          Copy handoff
        </button>
      </span>
    </div>
  );
}

function EndPreview(props: {
  hit: Row[];
  left: Row[];
  others: Row[];
  boardName: string;
  busy: boolean;
  end: () => void;
  back: () => void;
}) {
  const { hit, left, others } = props;
  const { provider } = hit[0]!;
  const agents = groupAgents(others).map(([, [o]]) => `${o!.mine ? 'Your' : `${o!.starterLabel}’s`} ${o!.provider}`);
  return (
    <div
      class="agent-details agent-preview"
      role="group"
      aria-labelledby="end-preview"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        props.back();
      }}
    >
      <b id="end-preview" tabIndex={-1}>
        {hit.length > 1
          ? `End all your ${provider} sessions on ${props.boardName}?`
          : hit[0]!.state === 'waiting'
            ? 'Cancel this waiting task?'
            : `End this ${provider} session?`}
      </b>
      <ul>
        {hit.map((x) => (
          <li key={x.sessionId}>
            <div>
              <span>{title(x)}</span>
              <small class="agent-effect">{effect(x)}</small>
              {unreadOf(x).map((m) => (
                <small key={m.id} class="agent-effect">
                  Cancels your unread message: “{m.message}”
                </small>
              ))}
            </div>
          </li>
        ))}
      </ul>
      <small>Not affected</small>
      <ul class="agent-keep">
        {left.map((x) => (
          <li key={x.sessionId}>
            {title(x)}
            {x.state === 'waiting' ? ' (still waiting)' : unreadOf(x).length ? ' (keeps its unread messages)' : ''}
          </li>
        ))}
        {agents.map((name) => (
          <li key={name}>{name}</li>
        ))}
        <li>Your {provider} sessions on other boards</li>
        <li>Your {provider} connection. It can open this board again when you ask.</li>
      </ul>
      <div class="agent-actions">
        <button type="button" class="agent-end" disabled={props.busy} onClick={props.end}>
          {verb(hit)}
        </button>
        <button type="button" disabled={props.busy} onClick={props.back}>
          Keep {hit.length > 1 ? 'them' : 'it'}
        </button>
      </div>
    </div>
  );
}

function AgentMessages({ sessions, busy, run, setRows }: PanelActions & { sessions: Row[] }) {
  const live = sessions.filter((x) => x.canSteer && x.messages);
  const modes = new Set(live.map((x) => x.messages!.mode));
  const mode = modes.size === 1 ? [...modes][0]! : null;
  // An exchange between two of these sessions is in both of their histories.
  const messages = [
    ...new Map(sessions.flatMap((x) => x.messages?.messages ?? []).map((m) => [m.id, m])).values(),
  ].sort((a, b) => a.createdAt - b.createdAt);
  if (!live.length && !messages.length) return null;
  return (
    <section class="task-messages" aria-label="Agent messages">
      <h3>Agent messages</h3>
      {live.length > 0 && (
        <select
          aria-label="Who can message this agent"
          value={mode ?? 'mixed'}
          disabled={busy}
          onChange={(e) => {
            const mode = e.currentTarget.value as Mode;
            void run(async () => {
              await Promise.all(
                live.map(async ({ sessionId }) => {
                  await request(`/agent/sessions/${sessionId}/messages`, { mode });
                  setRows((all) =>
                    all.map((x) =>
                      x.sessionId === sessionId && x.messages ? { ...x, messages: { ...x.messages, mode } } : x,
                    ),
                  );
                }),
              );
            });
          }}
        >
          {!mode && (
            <option value="mixed" disabled>
              Mixed
            </option>
          )}
          <option value="off">Off</option>
          <option value="own">My agents</option>
          <option value="shared" disabled={!live.every((x) => x.messages!.canShare)}>
            Other people’s agents
          </option>
        </select>
      )}
      <small>
        {!live.length
          ? 'Only the two agents and the people who started them can see each exchange.'
          : mode
            ? audience[mode]
            : 'This agent’s sessions have different settings. Choose one to use it for all of them.'}
      </small>
      <MessageList messages={messages} />
    </section>
  );
}

export function MessageList({ messages }: { messages: PeerMessage[] }) {
  return (
    <>
      {messages.map((m) => (
        <div key={m.id} class="task-message">
          <small>
            {peer(m.from)} → {peer(m.to)} · {m.status}
          </small>
          <p>{m.message}</p>
          {m.cardTitle && <small>Card: {m.cardTitle}</small>}
        </div>
      ))}
    </>
  );
}
