import { useEffect, useState } from 'preact/hooks';
import { BarHint } from './BarHint';
import { IconChevronRight, IconUndo } from '../icons';
import { useNow } from './use-now';
import { agentPhaseLabel } from '../../shared/agent-presence.js';
import { formatCountdown, gateRemainingMs } from '../../shared/approval-gates.js';
import { focusNode, nodes, selectedNodeIds } from '../state/canvas-store';
import { activeBoardId, browsingMemory } from '../state/boards-store';
import { showToast } from '../state/attention-bridge';
import { isLocalWorkbench } from '../state/workbench-transport';
import { agentSessionsEnabled, workspaceSettings } from '../state/workspace-settings';
import { useWorkspaceToggle } from './use-workspace-toggle';
import { askText } from './TextPrompt';
import { createNodeFromClient, hasBoardChat } from '../state/intent-bridge';
import { AgentMessages } from './AgentMessages';
import {
  activeSession,
  agentPresences,
  attachedSessions,
  rosterName,
  steerableAgents,
  writerColor,
} from '../state/presence-store';
import {
  type ApprovalGateView,
  endSession,
  heldGates,
  resolvedGates,
  pendingGates,
  refreshTimeline,
  reopenGate,
  resolveGate,
  scopeFence,
  sendSteering,
  setScopeFence,
  sessionPanelOpened,
  sessionWorkItems,
  type TimelineEntry,
  type TimelineEntryKind,
  type TimelineFilter,
  timelineEntries,
  timelineFilter,
  undoAgentEdit,
  undoReceipts,
  type WorkItemStatus,
  type WorkItemView,
} from '../state/session-store';

/**
 * Session panel (rail-chrome-v2 phase 4): the attached agent's work items,
 * approval gates, and timeline — the human's supervisory surface. Mounted
 * only while a session is attached (App gates it on sessionActive). Panel and
 * canvas are one system: a gate resolved here resolves the same AX gate the
 * on-canvas node controls see.
 */

/** Design status glyphs: queued · running · awaiting · done · vetoed. */
const WORK_GLYPH: Record<WorkItemStatus, 'queued' | 'running' | 'awaiting' | 'done' | 'vetoed'> = {
  todo: 'queued',
  'in-progress': 'running',
  blocked: 'awaiting',
  done: 'done',
  cancelled: 'vetoed',
};

/** Chip text per status. Deliberately NOT the glyph name: a cancelled item
 * (withdrawn, duplicate) was not "vetoed" by anyone — saying so misreads
 * the board's history. The glyph class keeps the design's visual tone. */
const WORK_STATUS_TEXT: Record<WorkItemStatus, string> = {
  todo: 'queued',
  'in-progress': 'running',
  blocked: 'awaiting',
  done: 'done',
  cancelled: 'cancelled',
};

// Each chip explains itself on hover — the row vocabulary is jargon otherwise.
const TIMELINE_FILTERS: Array<{ id: TimelineFilter; label: string; hint: string }> = [
  { id: 'all', label: 'All', hint: 'Everything below in one feed, newest first' },
  { id: 'update', label: 'Updates', hint: 'Board edits agents made — cards, edges, pins, work items' },
  { id: 'steer', label: 'Steer', hint: 'Instructions you sent to agents from the workbench' },
  { id: 'assistant', label: 'Assistant', hint: 'Messages agents posted for you to read' },
  { id: 'event', label: 'Events', hint: 'Run telemetry — tool runs, approvals, failures, policy notes' },
  { id: 'evidence', label: 'Evidence', hint: 'Proof agents recorded — test results, artifacts, links' },
];

const TIMELINE_FILTER_HINTS: Record<TimelineFilter, string> = Object.fromEntries(
  TIMELINE_FILTERS.map((chip) => [chip.id, chip.hint]),
) as Record<TimelineFilter, string>;

const TIMELINE_TONE: Record<TimelineEntryKind, string> = {
  policy: 'warn',
  prompt: 'accent',
  'assistant-message': 'muted',
  'tool-start': 'accent',
  'tool-result': 'ok',
  failure: 'danger',
  approval: 'warn',
  steering: 'purple',
  command: 'accent',
  note: 'muted',
  evidence: 'ok',
  steer: 'purple',
  update: 'purple',
  yield: 'warn',
};

function clock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function WorkItemRow({ item }: { item: WorkItemView }) {
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ boardId: string; nodeId: string } | null>(null);
  const boardId = activeBoardId.value;
  const boardNodes = nodes.value;
  const presentation = [...nodes.value.values()].find(
    (node) => node.type === 'status' && node.data.workItemId === item.id,
  );
  useEffect(() => {
    if (!pending) return;
    if (boardId === pending.boardId && !boardNodes.has(pending.nodeId)) return;
    if (boardId === pending.boardId) focusNode(pending.nodeId);
    setPending(null);
    setBusy(false);
  }, [pending, boardId, boardNodes]);
  const show = async () => {
    if (presentation) return focusNode(presentation.id);
    if (!boardId || busy) return;
    setBusy(true);
    const result = await createNodeFromClient({
      type: 'status',
      data: { workItemId: item.id },
      width: 360,
      height: 200,
      expectedBoardId: boardId,
    });
    if (result.ok && result.id && activeBoardId.value === boardId) {
      setPending({ boardId, nodeId: result.id });
    } else setBusy(false);
  };
  const glyph = WORK_GLYPH[item.status] ?? 'queued';
  const nodeId = item.nodeIds[0];
  return (
    <li class={`session-item status-${glyph}`} data-work-item-id={item.id}>
      <span class="session-glyph" aria-hidden="true" />
      <div class="session-item-main">
        <button type="button" class="session-item-title" disabled={!nodeId} onClick={() => nodeId && focusNode(nodeId)}>
          {item.title}
        </button>
        {item.detail && <div class="session-item-detail">{item.detail}</div>}
        <button type="button" class="session-show-work" disabled={busy} onClick={() => void show()}>
          {busy ? 'Showing…' : presentation ? 'Show card' : 'Show on board'}
        </button>
      </div>
      <span class="session-item-status">{WORK_STATUS_TEXT[item.status] ?? glyph}</span>
      <span class="session-item-time">{clock(item.updatedAt)}</span>
    </li>
  );
}

function GateRow({ gate, now }: { gate: ApprovalGateView; now: number }) {
  const [busy, setBusy] = useState<'approved' | 'rejected' | null>(null);
  const decide = async (decision: 'approved' | 'rejected') => {
    setBusy(decision);
    await resolveGate(gate, decision);
    setBusy(null);
  };
  const nodeId = gate.nodeIds[0];
  const remaining = gateRemainingMs(gate, now);
  return (
    <li class="session-item status-awaiting session-gate" data-gate-id={gate.id}>
      <span class="session-glyph" aria-hidden="true" />
      <div class="session-item-main">
        <button type="button" class="session-item-title" disabled={!nodeId} onClick={() => nodeId && focusNode(nodeId)}>
          {gate.title}
        </button>
        {gate.detail && <div class="session-item-detail">{gate.detail}</div>}
        {remaining !== null && (
          <div class="session-gate-ttl" data-testid="gate-countdown">
            auto-holds in {formatCountdown(remaining)} if unanswered
          </div>
        )}
        <div class="session-gate-actions">
          <button
            type="button"
            class="session-gate-approve"
            disabled={busy !== null}
            onClick={() => void decide('approved')}
          >
            {busy === 'approved' ? 'Approving…' : 'Approve'}
          </button>
          <button
            type="button"
            class="session-gate-reject"
            disabled={busy !== null}
            onClick={() => void decide('rejected')}
          >
            {busy === 'rejected' ? 'Rejecting…' : 'Reject'}
          </button>
        </div>
      </div>
      <span class="session-item-time">{clock(gate.createdAt)}</span>
    </li>
  );
}

function HeldGateRow({ gate }: { gate: ApprovalGateView }) {
  const [busy, setBusy] = useState(false);
  return (
    <li class="session-item status-vetoed session-gate-held" data-gate-id={gate.id}>
      <span class="session-glyph" aria-hidden="true" />
      <div class="session-item-main">
        <span class="session-item-title">{gate.title}</span>
        <div class="session-item-detail">Auto-held — no answer in time, the action did not proceed.</div>
        <div class="session-gate-actions">
          <button
            type="button"
            class="session-gate-reject"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void reopenGate(gate).finally(() => setBusy(false));
            }}
          >
            {busy ? 'Reopening…' : 'Reopen'}
          </button>
        </div>
      </div>
      <span class="session-item-status">held</span>
    </li>
  );
}

function answerLabel(gate: ApprovalGateView): string {
  const by = gate.resolvedBy;
  if (!by) return gate.status;
  const decision = gate.status === 'approved' ? 'Approved' : 'Rejected';
  if (by.actor === 'human') return `${decision} by you`;
  if (by.actor === 'system') return `${decision} by system`;
  const name = by.agentId || by.source || 'agent';
  return `${gate.selfAnswer ? 'Self-' : ''}${decision.toLowerCase()} by ${name}`;
}

function ResolvedGateRow({ gate }: { gate: ApprovalGateView }) {
  return (
    <li class={`session-item status-${gate.status}`} data-gate-id={gate.id}>
      <span class="session-glyph" aria-hidden="true" />
      <div class="session-item-main">
        <span class="session-item-title">{gate.title}</span>
        <div class="session-item-detail">{answerLabel(gate)}</div>
      </div>
    </li>
  );
}

/**
 * Scope row under the header: the fence the human granted, or the affordance
 * to grant one from the current selection. The server refuses agent writes
 * outside it; reads stay open.
 */
function ScopeRow() {
  const fence = scopeFence.value;
  const selected = selectedNodeIds.value.size;
  const [busy, setBusy] = useState(false);
  const apply = (nodeIds: string[] | null) => {
    setBusy(true);
    void setScopeFence(nodeIds).finally(() => setBusy(false));
  };
  return (
    <div class={`session-scope${fence ? ' is-fenced' : ''}`} data-testid="session-scope">
      <span class="session-scope-dot" aria-hidden="true" />
      {fence ? (
        <>
          <span class="session-scope-text">
            Scoped to <strong>{fence.nodeIds.length}</strong> card{fence.nodeIds.length === 1 ? '' : 's'} · writes
            outside are blocked
          </span>
          <button type="button" class="session-scope-action" disabled={busy} onClick={() => apply(null)}>
            Clear
          </button>
        </>
      ) : (
        <>
          <span class="session-scope-text">Unscoped — the agent may write anywhere</span>
          <BarHint
            label={selected === 0 ? 'Select cards on the canvas first' : 'Fence the agent to the selected cards'}
            align="end"
          >
            <button
              type="button"
              class="session-scope-action"
              disabled={busy || selected === 0}
              onClick={() => apply([...selectedNodeIds.value])}
            >
              Fence to selection{selected > 0 ? ` (${selected})` : ''}
            </button>
          </BarHint>
        </>
      )}
    </div>
  );
}

/** The row writer's display name: roster label when the key is a known writer, 'you' for the human. */
function writerDisplay(who: string): string {
  if (who === 'browser') return 'you';
  const match = agentPresences.value.find((presence) => presence.sessionId === who || presence.source === who);
  return match?.label ?? who;
}

function TimelineRow({ entry }: { entry: TimelineEntry }) {
  const undone = undoReceipts.value.get(entry.id);
  return (
    <li class={`session-timeline-row tone-${TIMELINE_TONE[entry.kind] ?? 'muted'}`}>
      <span class="session-timeline-dot" aria-hidden="true" />
      <div class="session-timeline-main">
        <div class="session-timeline-head">
          <span class="session-timeline-label">{entry.label}</span>
          {/* With several assistants on one board, "Assistant · 23:11" answers
              nothing — every row names its writer. */}
          {entry.who && (
            <span class="session-timeline-who" style={{ '--identity-color': writerColor(entry.who) }}>
              {writerDisplay(entry.who)}
            </span>
          )}
          <span class="session-item-time">{clock(entry.createdAt)}</span>
        </div>
        <div class="session-timeline-body">{entry.body}</div>
        {/* Item 10: one shared undo stack — the agent's latest edit can be
            undone from here; the agent hears about it as steering. */}
        {entry.undoMutationId && !undone && (
          <button
            type="button"
            class="session-timeline-undo"
            data-testid="timeline-undo"
            onClick={() => void undoAgentEdit(entry)}
          >
            <IconUndo size={14} /> undo this edit
          </button>
        )}
        {undone && <div class="session-timeline-undone">{undone}</div>}
      </div>
    </li>
  );
}

export async function confirmLocalEnd(name: string, count: number) {
  const title = count > 1 ? `End all ${count} sessions for ${name}?` : `End the session for ${name}?`;
  return (
    (await askText(title, null, {
      description:
        'This detaches the agent. Unread instructions stay queued and may be picked up if the agent reconnects.',
      confirm: count > 1 ? 'End all' : 'End',
    })) !== null
  );
}

function LocalAgentControls() {
  const { savingSettings, settingsError, toggleSetting } = useWorkspaceToggle();
  const board = browsingMemory.value ? null : activeBoardId.value;
  const groups = new Map<string, typeof attachedSessions.value>();
  for (const session of attachedSessions.value) {
    if (!board || session.onBoard === false) continue;
    const name = rosterName(session);
    groups.set(name, [...(groups.get(name) ?? []), session]);
  }
  function unchanged(name: string) {
    const current = attachedSessions.value.filter((s) => s.onBoard !== false && rosterName(s) === name);
    const previous = groups.get(name);
    return (
      board === activeBoardId.value &&
      !browsingMemory.value &&
      previous?.length === current.length &&
      previous.every((s) =>
        current.some((entry) => entry.sessionId === s.sessionId && entry.session?.startedAt === s.session?.startedAt),
      )
    );
  }
  async function followUp(name: string) {
    const message = await askText(`Follow up with ${name}`, 'What should the agent do next?', { confirm: 'Send' });
    if (!message?.trim()) return;
    const route = steerableAgents.value.find((agent) => agent.value === name && agent.steerable);
    if (
      !board ||
      !unchanged(name) ||
      !route?.target ||
      route.target === 'pmx:board-chat' ||
      !(await sendSteering(message.trim(), route.target, board))
    ) {
      showToast('remove', 'Follow-up not sent', 'Check the board and agent connection.');
      return;
    }
    showToast('context', `Follow-up queued for ${name}`);
  }
  return (
    <section class="session-list" aria-label="Local agents">
      {board && !groups.size && <div class="session-empty">No agents attached to this board.</div>}
      {[...groups].map(([name, sessions]) => (
        <div key={name} class="session-item local-agent" role="group" aria-label={name}>
          <div class="session-item-main">
            {name === 'Pi' && hasBoardChat() ? 'Pi (local attachment)' : name}
            {sessions.length > 1 && <div class="session-item-detail">{sessions.length} sessions</div>}
          </div>
          {steerableAgents.value.some((agent) => agent.value === name && agent.steerable) && (
            <button type="button" class="session-show-work" onClick={() => void followUp(name)}>
              Follow up
            </button>
          )}
          <button
            type="button"
            class="session-end"
            onClick={async () => {
              if (!(await confirmLocalEnd(name, sessions.length))) return;
              if (!unchanged(name)) {
                showToast('remove', 'Connections changed', 'Check the agents and try again.');
                return;
              }
              const results = await Promise.all(sessions.map(endSession));
              if (results.includes(false))
                showToast('remove', 'Could not end every attachment', 'Check the remaining connections.');
            }}
          >
            End
          </button>
        </div>
      ))}
      <label class="session-item local-tools">
        <input
          type="checkbox"
          checked={agentSessionsEnabled.value}
          aria-disabled={savingSettings || !workspaceSettings.value}
          onClick={(event) => {
            event.preventDefault();
            void toggleSetting('agentSessions');
          }}
        />
        <span>
          Show session tools
          <span class="session-item-detail">
            Show tasks, timeline, composer and receipts across this workspace. Agent access stays the same.
          </span>
        </span>
      </label>
      {settingsError && (
        <p class="settings-error" role="alert">
          Could not save settings. Try again.
        </p>
      )}
    </section>
  );
}

/** Approvals and write scope are safety controls, not an optional beta. */
export function AgentControls() {
  const gates = pendingGates.value;
  const now = useNow();
  if (!sessionPanelOpened.value && gates.length === 0) return null;
  return (
    <aside class="session-panel" aria-label="Agent controls">
      <header class="session-panel-header">
        <span class="session-panel-title">Agent controls</span>
        <span class="top-bar-spacer" />
        <button
          type="button"
          class="session-collapse"
          aria-label="Collapse agent controls"
          onClick={() => (sessionPanelOpened.value = false)}
          disabled={gates.length > 0}
        >
          <IconChevronRight />
        </button>
      </header>
      {(!isLocalWorkbench() || (activeBoardId.value && !browsingMemory.value)) && <ScopeRow />}
      <div class="session-panel-body">
        <ul class="session-list" aria-label="Approvals">
          {gates.map((gate) => (
            <GateRow key={gate.id} gate={gate} now={now} />
          ))}
          {heldGates.value.map((gate) => (
            <HeldGateRow key={gate.id} gate={gate} />
          ))}
          {resolvedGates.value.map((gate) => (
            <ResolvedGateRow key={gate.id} gate={gate} />
          ))}
        </ul>
        {isLocalWorkbench() && <LocalAgentControls />}
        {(!isLocalWorkbench() || (activeBoardId.value && !browsingMemory.value)) && (
          <AgentMessages key={activeBoardId.value} />
        )}
        {!isLocalWorkbench() &&
          attachedSessions.value.map((session) => (
            <div key={session.sessionId} class="session-item">
              <span class="session-item-main">{session.label}</span>
              <button type="button" class="session-end" onClick={() => void endSession(session)}>
                End attachment
              </button>
            </div>
          ))}
      </div>
    </aside>
  );
}

export function SessionPanel() {
  // A gate may temporarily expand the panel without turning that expansion
  // into a user preference. Once the last gate settles, only an explicitly
  // opened panel remains open.
  useEffect(
    () => () => {
      sessionPanelOpened.value = false;
    },
    [],
  );
  const session = activeSession.value;
  const items = sessionWorkItems.value;
  const gates = pendingGates.value;
  const held = heldGates.value;
  const resolved = resolvedGates.value;
  const entries = timelineEntries.value;
  const [workOpen, setWorkOpen] = useState(false);
  // Which filter chip the pointer/focus is on — drives the caption under the
  // row. Native `title` never renders in embedded panes, and an anchored
  // tooltip would clip against the row's own overflow-x scroll container.
  const [hoveredFilter, setHoveredFilter] = useState<TimelineFilter | null>(null);
  const now = useNow();

  // The timeline is read on mount; the SSE bridge refreshes it on every
  // ax-event-created while a session is attached.
  useEffect(() => {
    void refreshTimeline();
  }, []);

  const expanded = sessionPanelOpened.value || gates.length > 0;
  if (!expanded) {
    return (
      <aside class="session-panel is-collapsed" aria-label="Session (collapsed)">
        <button
          type="button"
          class="session-collapse"
          onClick={() => {
            sessionPanelOpened.value = true;
          }}
          aria-label="Expand session panel"
        >
          ‹
        </button>
        {session && (
          <span
            class={`session-collapsed-live phase-${session.phase}`}
            aria-label={`Session live: ${agentPhaseLabel(session)}`}
          >
            <span class="session-live-dot" aria-hidden="true" />
            live
          </span>
        )}
        <span class="session-collapsed-label">Session</span>
      </aside>
    );
  }

  return (
    <aside class="session-panel" aria-label="Session">
      <header class="session-panel-header">
        <span class="session-panel-title">Session</span>
        {session && (
          <BarHint label={agentPhaseLabel(session)} tapToOpen>
            <span class={`session-live phase-${session.phase}`}>
              <span class="session-live-dot" aria-hidden="true" />
              live
            </span>
          </BarHint>
        )}
        <span class="top-bar-spacer" />
        {session && !isLocalWorkbench() && (
          <BarHint label="End this session" body="A receipt and a snapshot of the board follow." align="end">
            <button type="button" class="session-end" onClick={() => void endSession(session)}>
              End
            </button>
          </BarHint>
        )}
        <button
          type="button"
          class="session-collapse"
          onClick={() => {
            sessionPanelOpened.value = false;
          }}
          aria-label="Collapse session panel"
        >
          <IconChevronRight />
        </button>
      </header>

      <ScopeRow />
      {(() => {
        // Fixed-position undo: the timeline row's "↩ undo this edit" chip
        // proved unfindable in live testing (three rounds of a user hunting
        // it). Whenever the agent's edit tops the shared stack, the same
        // affordance also sits here — always in the same place.
        const undoable = entries.find((entry) => entry.undoMutationId && !undoReceipts.value.has(entry.id));
        if (!undoable) return null;
        return (
          <div key={undoable.undoMutationId} class="session-undo-row" data-testid="session-undo-row">
            <span class="session-undo-text">Agent edit on top: {undoable.body}</span>
            <button type="button" class="session-undo-btn" onClick={() => void undoAgentEdit(undoable)}>
              <IconUndo size={14} /> Undo
            </button>
          </div>
        );
      })()}

      <div class="session-panel-body">
        <section class="session-section">
          {(() => {
            // Collapsed by default — the timeline is the panel's main feed and
            // a stack of done cards buried it. The header keeps the live
            // signal (pulsing dot + running count); pending gates FORCE the
            // list open, their approve/reject buttons live here.
            const running = items.filter((item) => item.status === 'in-progress' || item.status === 'todo').length;
            // Cancelled items are not outstanding work — "18/20 done" over a
            // board with 2 cancelled duplicates reads as work remaining when
            // none does. Count done against the non-cancelled set and name the
            // cancelled rest.
            const active = items.filter((item) => item.status !== 'cancelled');
            const done = active.filter((item) => item.status === 'done').length;
            const cancelled = items.length - active.length;
            // Only PENDING gates force the list open — they need a decision.
            // A held gate is settled (its Reopen is optional) and was pinning
            // the whole panel un-collapsible (0.5.0 readiness, human report).
            const mustShow = gates.length > 0;
            const showList = workOpen || mustShow;
            const summary =
              running > 0
                ? `${running} running`
                : active.length > 0
                  ? `${done}/${active.length} done${cancelled > 0 ? ` · ${cancelled} cancelled` : ''}`
                  : items.length > 0
                    ? `${items.length} cancelled`
                    : 'none yet';
            return (
              <>
                <button
                  type="button"
                  class="session-section-toggle"
                  aria-expanded={showList}
                  data-testid="work-items-toggle"
                  onClick={() => setWorkOpen((open) => !open)}
                >
                  <span class="session-section-title">Work items</span>
                  <span class="session-work-summary">
                    {running > 0 && <span class="session-work-dot" aria-hidden="true" />}
                    {summary}
                  </span>
                  <span class={`session-section-chevron${showList ? ' is-open' : ''}`} aria-hidden="true">
                    <IconChevronRight size={14} />
                  </span>
                </button>
                {showList &&
                  (gates.length === 0 && held.length === 0 && resolved.length === 0 && items.length === 0 ? (
                    <div class="session-empty">No work items yet — the agent's tasks and gates appear here.</div>
                  ) : (
                    <ul class="session-list" aria-live="polite" aria-label="Work items and gates">
                      {gates.map((gate) => (
                        <GateRow key={gate.id} gate={gate} now={now} />
                      ))}
                      {held.map((gate) => (
                        <HeldGateRow key={gate.id} gate={gate} />
                      ))}
                      {resolved.map((gate) => (
                        <ResolvedGateRow key={gate.id} gate={gate} />
                      ))}
                      {items.map((item) => (
                        <WorkItemRow key={item.id} item={item} />
                      ))}
                    </ul>
                  ))}
              </>
            );
          })()}
        </section>

        {isLocalWorkbench() && <LocalAgentControls />}
        <AgentMessages key={activeBoardId.value} />
        <section class="session-section">
          <h3 class="session-section-title">Timeline</h3>
          <div class="session-timeline-filters" role="group" aria-label="Filter timeline">
            {TIMELINE_FILTERS.map((chip) => (
              <button
                key={chip.id}
                type="button"
                class={`activity-filter${timelineFilter.value === chip.id ? ' is-active' : ''}`}
                aria-pressed={timelineFilter.value === chip.id}
                onMouseEnter={() => setHoveredFilter(chip.id)}
                onMouseLeave={() => setHoveredFilter((current) => (current === chip.id ? null : current))}
                onFocus={() => setHoveredFilter(chip.id)}
                onBlur={() => setHoveredFilter((current) => (current === chip.id ? null : current))}
                onClick={() => {
                  timelineFilter.value = chip.id;
                }}
              >
                {chip.label}
              </button>
            ))}
          </div>
          {/* The hovered (else active) chip's meaning, always in normal flow —
              visible on every surface, including ones without native tooltips. */}
          <div class="session-timeline-hint" data-testid="timeline-filter-hint">
            {TIMELINE_FILTER_HINTS[hoveredFilter ?? timelineFilter.value]}
          </div>
          {entries.length === 0 ? (
            <div class="session-empty">
              {timelineFilter.value === 'all' ? 'Nothing recorded yet.' : 'Nothing of this kind yet.'}
            </div>
          ) : (
            <ul class="session-list session-timeline" aria-live="polite" aria-label="Timeline">
              {entries.map((entry) => (
                <TimelineRow key={entry.id} entry={entry} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </aside>
  );
}
