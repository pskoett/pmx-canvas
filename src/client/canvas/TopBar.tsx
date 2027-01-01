import { exportDialogOpen } from './ExportDialog';
import { activeBoard, activeBoardId, boardsLoaded, browsingMemory } from '../state/boards-store';
import { BoardSwitcher } from './BoardSwitcher';
import { BoardViewers } from './BoardViewers';
import { BoardPinButton } from './BoardPinButton';
import { ContextChip } from './ContextChip';
import { isBoxWorkbench, isHostedWorkbench, isLocalWorkbench, workbenchFetch } from '../state/workbench-transport';
import type { ComponentChildren } from 'preact';
import { startPresentation } from '../state/presentation';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { IconFitAll, IconZoomIn, IconZoomOut, IconClose } from '../icons';
import {
  animateViewport,
  connectionStatus,
  contextPinnedNodeIds,
  edges,
  fitAll,
  hasInitialServerLayout,
  nodes,
  selectedNodeIds,
  sessionId,
  traceEnabled,
  viewport,
  zoomByFactor,
} from '../state/canvas-store';
import { modChord } from '../utils/platform';
import { canvasArea } from './canvas-area';
import { BarHint, BarPortal } from './BarHint';
import { degradedState } from './ConnectionBanner';
import { ExternalWriterIndicator } from './ExternalWriters';
import { useNow } from './use-now';
import { type AgentPresence, agentPhaseLabel } from '../../shared/agent-presence.js';
import { activeSession, agentPresences, attachedSessions, writerColor, writerInitial } from '../state/presence-store';
import { boardCursors, myBoxAgents } from '../state/box-agents';
import {
  activityLens,
  endSession,
  pendingGates,
  sessionPanelOpened,
  setActivityLens,
  startSession,
} from '../state/session-store';
import { formatCountdown, gateRemainingMs } from '../../shared/approval-gates.js';
import { agentSessionsEnabled } from '../state/workspace-settings';
import { accountName, humanName, isMacBoard, setHumanName } from '../state/human-store';
import { tabAgentKey } from '../state/intent-bridge';
import { HUMAN_NAME_MAX_LENGTH } from '../../shared/human-presence.js';
import { askText } from './TextPrompt';
import { confirmLocalEnd } from './SessionPanel';

const PRESENT_DESCRIPTION = (
  <span style={{ whiteSpace: 'pre-line' }}>
    {
      'A presentation follows either a saved tour or the board’s groups.\n\nSaved tour: ask your agent to define the stops and their order. Each stop can focus on a card, a group, a rectangular area, or a specific camera position.\n\nNo saved tour: every group becomes a stop, ordered top-to-bottom, then left-to-right. It doesn’t automatically visit every card.'
    }
  </span>
);

function exportBoard() {
  if (isBoxWorkbench() && activeBoardId.value)
    location.assign(`/shared/export?${new URLSearchParams({ board: activeBoardId.value })}`);
  else exportDialogOpen.value = true;
}
const openComments = () => window.dispatchEvent(new Event('pmx-comments'));
import { votingAvailable, votingOpen } from './IdeaVoting';
const openVoting = () => {
  votingOpen.value = true;
};

/**
 * The attached session's chip (rail-chrome-v2 phase 3): phase-colored, with a
 * dot that pulses while the agent thinks or runs a tool. Renders ONLY while a
 * session is attached — the quiet board shows nothing here until phase 5
 * lands the "Start agent session" affordance.
 */
const AGENT_CHIP_LIMIT = 3;
const AGENT_PHASE_RANK: Record<string, number> = { 'waiting-approval': 0, thinking: 1, tooling: 2, idle: 3 };

function AgentChip() {
  const [opened, setOpened] = useState<{ id: string | null; button: HTMLButtonElement } | null>(null);
  const [phone, setPhone] = useState(() => window.matchMedia('(max-width: 480px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 480px)');
    const update = () => setPhone(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const popover = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!opened) return;
    const close = (event: PointerEvent) => {
      if (!popover.current?.contains(event.target as Node) && !opened.button.contains(event.target as Node))
        setOpened(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        setOpened(null);
        opened.button.focus({ preventScroll: true });
      }
    };
    const onResize = () => setOpened(null);
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [opened]);
  // Every attached session gets its chip — with several agents on the board,
  // showing only the first hid the rest from the top bar entirely. But one
  // chip PER agent floods the bar on a many-agent board (user feedback,
  // 0.5.1 cycle: 16 unshrinkable chips shoved the zoom cluster out of the
  // bar and over the session panel, and the total was invisible): the most
  // active few wear their own chips and the rest fold into a census chip
  // that always names the total.
  const box = isBoxWorkbench();
  const allSessions = attachedSessions.value;
  const cursors = boardCursors.value;
  // With personal connections the agent panel lists every session, so an agent opens there.
  const personal = box && document.documentElement.hasAttribute('data-task-sessions');
  // A person's own agents stay here while idle, so they can be found, steered and ended.
  const resting = myBoxAgents.value.filter(
    (a) => a.sessions && !cursors.some((c) => a.sessions!.includes(c.sessionId)),
  );
  useEffect(() => {
    if (opened && !opened.button.isConnected) setOpened(null);
  }, [allSessions, cursors, opened]);
  if (
    box
      ? browsingMemory.value || !(cursors.length + resting.length)
      : !agentSessionsEnabled.value || !allSessions.length
  )
    return null;
  // Attached workers are represented by their orchestrator's roll-up, not a
  // second top-level chip of their own. Orphans remain visible.
  const sessions = allSessions.filter(
    (session) =>
      !session.parentAgentId ||
      !allSessions.some(
        (candidate) =>
          candidate.sessionId !== session.sessionId &&
          !candidate.parentAgentId &&
          (candidate.sessionId === session.parentAgentId || candidate.source === session.parentAgentId),
      ),
  );
  // On a Box each person's agent is one entry, showing what its busiest session does.
  const byAgent = new Map<string, typeof cursors>();
  if (box)
    for (const c of cursors) {
      const key = JSON.stringify([c.provider, c.starterKey ?? c.ownerLabel]);
      byAgent.set(key, [...(byAgent.get(key) ?? []), c]);
    }
  const roster = box
    ? [
        ...[...byAgent].map(([key, group]) => {
          const { action } = group.find((c) => c.action !== 'Connected') ?? group[0]!;
          const listening = myBoxAgents.value.some((a) => a.polling && a.sessions?.includes(group[0]!.sessionId));
          return {
            sessionId: key,
            label: `${group[0]!.provider} · ${group[0]!.ownerLabel}`,
            count: group.length,
            phase: !listening && action === 'Connected' ? 'idle' : 'tooling',
            activity: listening ? 'Listening' : (action as string),
            panelId: group[0]!.sessionId,
            local: undefined,
          };
        }),
        ...resting.map((a) => ({
          sessionId: `${a.label} · ${a.owner}`,
          label: `${a.label} · ${a.owner}`,
          count: a.sessions!.length,
          phase: 'idle',
          activity: a.polling ? 'Listening' : a.idle ? 'Idle' : 'Connected',
          panelId: a.sessions![0],
          local: undefined,
        })),
      ]
    : sessions.map((s) => ({
        sessionId: s.sessionId,
        label: s.label,
        count: 1,
        phase: s.phase,
        activity: agentPhaseLabel(s),
        panelId: undefined,
        local: s,
      }));
  const ranked = roster.sort((a, b) => (AGENT_PHASE_RANK[a.phase] ?? 4) - (AGENT_PHASE_RANK[b.phase] ?? 4));
  const limit = phone && ranked.length > 1 ? 0 : AGENT_CHIP_LIMIT;
  const visible = ranked.slice(0, limit);
  const overflow = ranked.slice(limit);
  const toggle = (id: string | null, button: HTMLButtonElement) => setOpened(opened?.id === id ? null : { id, button });
  const openPanel = (sessionId: string | null) => {
    setOpened(null);
    window.dispatchEvent(new CustomEvent('pmx-agent-details', { detail: { sessionId } }));
  };
  const showAll = opened?.id === null;
  const details = showAll ? ranked : ranked.filter((s) => s.sessionId === opened?.id);
  return (
    <>
      {/* The chips live in their own clipping flex wrapper: each chip keeps
          its natural readable width and the WRAPPER absorbs the squeeze,
          clipping at its edge — no per-child shrink cascade, and chip
          content can never paint over the census, meter, or zoom cluster. */}
      <span class={`agent-chips${overflow.length ? ' has-overflow' : ''}`}>
        {visible.map((session) => {
          // Fleet roll-up: workers declaring this session as their parent count
          // into its chip instead of growing the bar one chip per worker. A
          // worker's own chip carries no roll-up: same-source siblings would
          // otherwise match it through `session.source`.
          const local = session.local;
          const workers =
            !local || local.parentAgentId
              ? 0
              : agentPresences.value.filter(
                  (presence) =>
                    presence.parentAgentId != null &&
                    (presence.parentAgentId === session.sessionId || presence.parentAgentId === local.source),
                ).length;
          return (
            <BarHint
              key={session.sessionId}
              label={`Agent session — ${session.label}`}
              tapToOpen
              body={
                local
                  ? 'What this attached agent is doing right now. Steer it from the composer below.'
                  : `${session.label} · ${session.activity}`
              }
            >
              <span
                class={`agent-chip phase-${session.phase}`}
                data-phase={session.phase}
                style={{ '--identity-color': writerColor(session.sessionId) }}
              >
                <button
                  type="button"
                  class="agent-chip-initial"
                  aria-label={`${session.label} session details`}
                  aria-expanded={personal ? undefined : opened?.id === session.sessionId}
                  aria-haspopup={personal ? undefined : 'dialog'}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (personal) openPanel(session.panelId!);
                    else toggle(session.sessionId, event.currentTarget);
                  }}
                >
                  {writerInitial(session.label)}
                  <span class="agent-chip-dot" aria-hidden="true" />
                </button>
                <span class="agent-chip-dot" aria-hidden="true" />
                <span class="agent-chip-label">{session.activity}</span>
                <span class="agent-chip-who hud-collapsible-text">{session.label}</span>
                {local && <SessionTouches session={local} />}
                {workers > 0 && (
                  <span class="agent-chip-workers">
                    +{workers} worker{workers === 1 ? '' : 's'}
                  </span>
                )}
                {local && (
                  <button
                    type="button"
                    class="agent-chip-end"
                    aria-label={`End ${session.label} session`}
                    onClick={async (e) => {
                      // The chip sits inside a tap-to-open hint — ending a session
                      // must not also open it.
                      e.stopPropagation();
                      const board = activeBoardId.value;
                      if (
                        isLocalWorkbench() &&
                        (!(await confirmLocalEnd(session.label, 1)) ||
                          board !== activeBoardId.value ||
                          !attachedSessions.value.some(
                            (s) =>
                              s.sessionId === local.sessionId &&
                              s.session?.startedAt === local.session?.startedAt &&
                              s.label === local.label,
                          ))
                      )
                        return;
                      void endSession({ source: local.source, agentId: local.agentId });
                    }}
                  >
                    <IconClose size={14} />
                  </button>
                )}
              </span>
            </BarHint>
          );
        })}
      </span>
      {overflow.length > 0 && (
        <button
          type="button"
          class="agent-chip agent-chip-more"
          data-testid="agent-chip-more"
          aria-label={`Show all ${ranked.length} agents on this board`}
          aria-haspopup="dialog"
          aria-expanded={showAll}
          onClick={(e) => toggle(null, e.currentTarget)}
        >
          {visible.length > 0 && `+${overflow.length} · `}
          {ranked.length} agents
        </button>
      )}
      {opened && details.length > 0 && (
        <BarPortal>
          <div
            ref={popover}
            class="agent-session-popover"
            role="dialog"
            aria-label={showAll ? 'Agents on this board' : `${details[0]!.label} session details`}
            style={{
              right: `clamp(12px, ${window.innerWidth - opened.button.getBoundingClientRect().right}px, 100vw - 252px)`,
              top: `${opened.button.getBoundingClientRect().bottom + 8}px`,
            }}
          >
            {showAll && <strong>Agents on this board</strong>}
            {details.map((session) => (
              <div key={session.sessionId} class={`agent-session-popover-head phase-${session.phase}`}>
                <span class="agent-chip-dot" aria-hidden="true" />
                <strong>
                  {session.label}
                  {session.count > 1 && ` · ${session.count} sessions`} · {session.activity}
                </strong>
              </div>
            ))}
            {personal && (
              <button type="button" class="session-receipt-link" onClick={() => openPanel(null)}>
                Details and End
              </button>
            )}
            {!showAll && details[0]!.local && (
              <>
                <SessionTouches session={details[0]!.local} popover />
                <button
                  type="button"
                  class="session-receipt-link"
                  onClick={() => {
                    sessionPanelOpened.value = true;
                    setOpened(null);
                  }}
                >
                  Open session panel
                </button>
              </>
            )}
          </div>
        </BarPortal>
      )}
    </>
  );
}

/**
 * What the session has done so far (AgentContext.dc.html lens, Pane600
 * "Claude · 4 read · 1 edited"): the counts, and a press dims every card it
 * has not touched. Hidden until it has touched something.
 */
function SessionTouches({ session, popover = false }: { session: AgentPresence; popover?: boolean }) {
  const touches = session.session;
  const parts = touches
    ? (
        [
          ['read', touches.read.length],
          ['created', touches.created.length],
          ['edited', touches.edited.length],
          ['pinned', touches.pinned.length],
        ] as const
      ).filter(([, count]) => count > 0)
    : [];
  const lens = activityLens.value;
  const on = lens?.kind === 'live' && lens.sessionId === session.sessionId;
  // While its lens is on the button stays, even at zero, so it can be turned off.
  if (parts.length === 0 && !on && !popover) return null;
  const counts = parts.map(([word, count]) => `${count} ${word}`).join(' · ') || 'nothing yet';
  if (popover)
    return (
      <>
        <span class="agent-session-counts">{counts}</span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          class={`session-receipt-lens${on ? ' is-on' : ''}`}
          onClick={() => setActivityLens(!on, { sessionId: session.sessionId })}
        >
          <span class="session-receipt-lens-track" aria-hidden="true">
            <span class="session-receipt-lens-knob" />
          </span>
          Dim untouched cards
        </button>
      </>
    );
  return (
    <button
      type="button"
      class={`agent-chip-touches${on ? ' is-on' : ''}`}
      aria-pressed={on}
      aria-label={`This session: ${parts.map(([word, count]) => `${count} ${word}`).join(', ') || 'nothing yet'}. ${on ? 'Show all cards' : 'Dim untouched cards'}`}
      onClick={(event) => {
        // Inside the chip's tap-to-open hint: toggling the lens must not open it.
        event.stopPropagation();
        setActivityLens(!on, { sessionId: session.sessionId });
      }}
    >
      {counts}
    </button>
  );
}

/**
 * Amber escalation badge while any approval gate is pending in an attached
 * session: "1 gate · 4:31" — the countdown is the soonest auto-hold.
 */
function GateBadge() {
  const count = pendingGates.value.length;
  const active = count > 0;
  const now = useNow(active ? 1000 : 0);
  if (!active) return null;
  const soonest = pendingGates.value
    .map((gate) => gateRemainingMs(gate, now))
    .filter((ms): ms is number => ms !== null)
    .sort((a, b) => a - b)[0];
  return (
    <BarHint
      label="Approval gates waiting on you"
      body="Open agent controls to approve or reject. Unanswered gates auto-hold when the countdown runs out."
    >
      <button type="button" class="gate-badge" onClick={() => (sessionPanelOpened.value = true)}>
        {count} gate{count === 1 ? '' : 's'}
        {soonest !== undefined && ` · ${formatCountdown(soonest)}`}
      </button>
    </BarHint>
  );
}

/**
 * Quiet-board affordance (rail-chrome-v2 phase 5): attach a human-started
 * session. The agent's subsequent MCP/HTTP writes are attributed to it, which
 * is what turns the quiet board into a Focus Session with a cursor and panel.
 */
function StartSessionButton() {
  const [busy, setBusy] = useState(false);
  if (document.documentElement.hasAttribute('data-task-sessions'))
    return (
      <span
        data-task-panel=""
        data-board={browsingMemory.value ? '' : (activeBoardId.value ?? '')}
        data-selection={JSON.stringify([...selectedNodeIds.value])}
        ref={(slot) => {
          if (slot)
            Object.assign(slot, {
              readTaskCards: () =>
                Array.from(nodes.peek().values(), (n) => ({
                  id: n.id,
                  title: typeof n.data.title === 'string' && n.data.title ? n.data.title : n.id,
                  pinned: contextPinnedNodeIds.peek().has(n.id),
                })),
            });
        }}
      />
    );
  if (!agentSessionsEnabled.value || activeSession.value) return null;
  return (
    <BarHint
      label="Start an agent session"
      body="Attaches a session to this board: the next agent that writes here is adopted into it, and you get the panel, composer, and receipt."
    >
      <button
        type="button"
        class="start-session-btn"
        aria-label={isLocalWorkbench() ? 'Start agent session' : 'Start agent session beta'}
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void startSession().finally(() => setBusy(false));
        }}
      >
        <span class="start-session-dot" aria-hidden="true" />
        <span class="start-session-label">Start agent session</span>
        {!isLocalWorkbench() && <span class="beta-tag">beta</span>}
      </button>
    </BarHint>
  );
}

/**
 * The slim 44px top bar (rail-chrome-v2 phase 1): connection state, board
 * identity on the left, view controls on the right. `overflow:hidden` +
 * `min-width:0` discipline throughout — the title ellipsizes, meta collapses
 * below 1180px, and nothing ever wraps to a second row.
 */
export function TopBar() {
  const barRef = useRef<HTMLDivElement>(null);
  const [shareBoard, setShareBoard] = useState<string>();
  useLayoutEffect(() => {
    if (!isMacBoard) return;
    const root = document.documentElement;
    const update = () => setShareBoard(root.dataset.macShare);
    const observer = new MutationObserver(update);
    observer.observe(root, { attributes: true, attributeFilter: ['data-mac-share'] });
    update();
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const bar = barRef.current;
    const controls = bar?.querySelector<HTMLElement>('.top-bar-right');
    const spacer = bar?.querySelector<HTMLElement>('.top-bar-spacer');
    if (!bar || !controls || !spacer) return;
    // Fold by actual content, not only window width: session counts and agent
    // names can fill a wide pane too. Re-evaluate from the full layout so a
    // resize or ended session can unfold it again.
    const fit = () => {
      const menuOpen = bar.querySelector('.top-bar-more [aria-expanded="true"]');
      bar.classList.remove('is-folded', 'is-compact', 'is-back-short');
      const overflow = () => controls.getBoundingClientRect().right > bar.getBoundingClientRect().right - 14;
      // A resize or updated count must not hide the menu under its pointer.
      // The board names shrink before anything overflows, so fold as soon as no free space is left.
      if (menuOpen || spacer.offsetWidth === 0) bar.classList.add('is-folded');
      // Folding was not enough: the Back button keeps only its arrow.
      if (spacer.offsetWidth === 0) bar.classList.add('is-back-short');
      if (overflow()) bar.classList.add('is-compact');
    };
    const resize = new ResizeObserver(fit);
    resize.observe(bar);
    const content = new MutationObserver(fit);
    content.observe(bar, { childList: true, characterData: true, subtree: true });
    fit();
    return () => {
      resize.disconnect();
      content.disconnect();
    };
  }, []);
  const status = connectionStatus.value;
  const hasSynced = hasInitialServerLayout.value;
  const onHome = activeBoardId.value === null || browsingMemory.value;
  const roam = document.documentElement.hasAttribute('data-single-board');
  const macShare = !onHome && shareBoard === activeBoardId.value;
  const share = (macShare ||
    isBoxWorkbench() ||
    (roam && document.documentElement.hasAttribute('data-roam-owner'))) && (
    <button
      type="button"
      class="present-button share-trigger"
      data-pmx-access={isBoxWorkbench() ? 'share' : undefined}
      onClick={roam ? () => window.parent.postMessage({ roamPanel: 'share' }, '*') : undefined}
      data-board={onHome ? '' : activeBoardId.value}
      disabled={!boardsLoaded.value}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        aria-hidden="true"
      >
        <path d="M12 15V3m-4 4 4-4 4 4M6 11H4v10h16V11h-2" />
      </svg>
      Share
    </button>
  );
  const v = viewport.value;
  const nodeCount = nodes.value.size;
  const edgeCount = edges.value.size;
  const isTraceOn = traceEnabled.value;
  const traceNodeCount = Array.from(nodes.value.values()).filter((n) => n.type === 'trace').length;

  // Until the board list arrives, the switcher shows the workspace basename
  // (fetched once from /health).
  const [workspaceName, setWorkspaceName] = useState<string>('');
  const accountButton = useRef<HTMLButtonElement>(null);
  const [managesAccess, setManagesAccess] = useState(false);
  useEffect(() => {
    let cancelled = false;
    workbenchFetch('/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { workspace?: string } | null) => {
        if (cancelled || typeof data?.workspace !== 'string' || !data.workspace) return;
        const base = data.workspace
          .replace(/[\\/]+$/, '')
          .split(/[\\/]/)
          .pop();
        if (base) setWorkspaceName(base);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const degraded = degradedState.value;
  const statusTitle = degraded ?? (status === 'connected' && !hasSynced ? 'syncing' : status);
  const pinTarget = activeBoard();
  const countsLabel = hasSynced
    ? [
        `${nodeCount} card${nodeCount !== 1 ? 's' : ''}`,
        ...(edgeCount > 0 ? [`${edgeCount} edge${edgeCount !== 1 ? 's' : ''}`] : []),
        ...(traceNodeCount > 0
          ? [`${traceNodeCount} trace${traceNodeCount !== 1 ? 's' : ''}`]
          : isTraceOn
            ? ['trace armed']
            : []),
      ].join(' · ')
    : 'Syncing canvas…';

  const handleFit = () => {
    const area = canvasArea();
    fitAll(area.width, area.height);
  };

  return (
    <div class="top-bar" ref={barRef}>
      <BarHint
        label={`Canvas status: ${statusTitle}`}
        tapToOpen
        body="Live updates stream in over SSE; amber means reconnecting."
        align="start"
      >
        <span class={`connection-dot ${degraded ?? status}`} aria-label={`Canvas status: ${statusTitle}`} />
      </BarHint>
      <BoardSwitcher fallbackName={workspaceName || 'PMX Canvas'} />
      {pinTarget && !browsingMemory.value && <BoardPinButton board={pinTarget} />}
      {!onHome && (
        <>
          <span class="top-bar-meta hud-collapsible-text">{sessionId.value ? sessionId.value.slice(0, 12) : '…'}</span>
          <span class="top-bar-meta hud-collapsible-text">{countsLabel}</span>
        </>
      )}

      <span class="top-bar-spacer" />

      {/* Keep the context summary; fold controls before compacting sessions
          when the actual content fills the bar (ContextChip600.dc.html). */}
      <div class="top-bar-right">
        <AgentChip />
        <GateBadge />
        <ContextChip />
        {(!isBoxWorkbench() || !boardCursors.value.length) && <ExternalWriterIndicator />}
        {!isHostedWorkbench() && <StartSessionButton />}

        {!onHome && (
          <>
            <div class="top-bar-sep" />
            <div class="top-bar-actions">
              {votingAvailable.value && (
                <button class="present-button" onClick={openVoting}>
                  Voting
                </button>
              )}
              {isBoxWorkbench() && (
                <button class="present-button" onClick={openComments}>
                  Comments
                </button>
              )}
              {activeBoardId.value && (
                <BarHint
                  label="Export board"
                  body="One HTML file of this board that anyone can open, no install needed."
                >
                  <button type="button" class="present-button" onClick={exportBoard}>
                    Export
                  </button>
                </BarHint>
              )}
              {activeBoardId.value && (
                <BarHint
                  id="present-hint"
                  label="Present board"
                  body={PRESENT_DESCRIPTION}
                  align="end"
                  fitWithin="body"
                >
                  <button
                    type="button"
                    class="present-button"
                    aria-describedby="present-hint"
                    onClick={() => {
                      void startPresentation();
                    }}
                  >
                    Present
                  </button>
                </BarHint>
              )}
            </div>
          </>
        )}
        {roam && (
          <button
            type="button"
            class="present-button"
            onClick={() => window.parent.postMessage({ roamPanel: 'review' }, '*')}
          >
            Review
          </button>
        )}
        {share}
        {!onHome && (
          <>
            <div class="top-bar-actions">
              <BarHint label="Zoom out" shortcut={modChord('\u2212')}>
                <button type="button" class="top-bar-btn" onClick={() => zoomByFactor(1 / 1.25)} aria-label="Zoom out">
                  <IconZoomOut />
                </button>
              </BarHint>
              <BarHint label="Reset zoom" shortcut={modChord('0')}>
                <button
                  type="button"
                  class="top-bar-zoom-label"
                  onClick={() => animateViewport({ x: 0, y: 0, scale: 1 }, 250)}
                  aria-label="Reset view"
                >
                  {Math.round(v.scale * 100)}%
                </button>
              </BarHint>
              <BarHint label="Zoom in" shortcut={modChord('+')}>
                <button type="button" class="top-bar-btn" onClick={() => zoomByFactor(1.25)} aria-label="Zoom in">
                  <IconZoomIn />
                </button>
              </BarHint>
              <BarHint label="Fit all" shortcut="F" align="end">
                <button type="button" class="top-bar-btn" onClick={handleFit} aria-label="Fit canvas">
                  <IconFitAll />
                </button>
              </BarHint>
            </div>
            <TopBarMore boardOpen={!!activeBoardId.value} onFit={handleFit} />
          </>
        )}
        {!isHostedWorkbench() && !tabAgentKey && (
          <span class="human-name-control">
            {accountName ? (
              <span
                class="account-cluster"
                onKeyDown={(event) => {
                  // Let the open popover own Tab and Escape before canvas shortcuts.
                  if (event.currentTarget.querySelector(':popover-open')) event.stopPropagation();
                }}
              >
                {!onHome && activeBoardId.value && (
                  <BoardViewers key={activeBoardId.value} board={activeBoardId.value} self={accountName} />
                )}
                <button
                  ref={accountButton}
                  type="button"
                  class="top-bar-btn human-name-button account-avatar"
                  aria-label={`Account: ${accountName}`}
                  popovertarget="hosted-account"
                >
                  {writerInitial(accountName)}
                  {document.documentElement.dataset.accountPicture && (
                    <img
                      src={document.documentElement.dataset.accountPicture}
                      alt=""
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        e.currentTarget.hidden = true;
                      }}
                    />
                  )}
                </button>
                <form
                  id="hosted-account"
                  popover="auto"
                  class="toolbar-menu"
                  method="post"
                  action="/auth/logout"
                  // The Access dialog updates this attribute when an admin is added or removed.
                  onBeforeToggle={() => setManagesAccess('managesAccess' in document.documentElement.dataset)}
                >
                  <span class="toolbar-menu-heading">
                    {document.documentElement.dataset.accountProvider
                      ? `Signed in with ${document.documentElement.dataset.accountProvider}`
                      : 'Signed in as'}
                  </span>
                  <strong>{accountName}</strong>
                  <div class="toolbar-menu-divider" />
                  <button
                    class="toolbar-menu-item"
                    type="button"
                    onClick={(event) => {
                      event.currentTarget.form?.hidePopover();
                      // Closing the dialog returns focus here.
                      accountButton.current?.focus();
                      window.dispatchEvent(new Event('pmx-access-settings'));
                    }}
                  >
                    {managesAccess ? 'People & access' : 'Your access'}
                  </button>
                  <button class="toolbar-menu-item" type="submit">
                    Sign out
                  </button>
                </form>
              </span>
            ) : (
              <BarHint label="Your name" body={`Shown on your cursor: ${humanName.value}`} align="end">
                <button
                  type="button"
                  class="top-bar-btn human-name-button"
                  aria-label={`Your name: ${humanName.value}`}
                  aria-haspopup="dialog"
                  onClick={async (event) => {
                    const button = event.currentTarget;
                    const name = await askText('Your name on this canvas', 'e.g. Alex', {
                      initial: humanName.value,
                      confirm: 'Save name',
                      maxLength: HUMAN_NAME_MAX_LENGTH,
                      description: isMacBoard
                        ? 'Shown on your cursor across local boards. Saved on this Mac. This name grants no access.'
                        : 'Shown on your cursor. Self-reported, not a verified identity or an access grant. Saved in this browser.',
                    });
                    if (name !== null) setHumanName(name);
                    button.focus({ preventScroll: true });
                  }}
                >
                  {writerInitial(humanName.value)}
                </button>
              </BarHint>
            )}
          </span>
        )}
      </div>
    </div>
  );
}

/** Narrow bars fold Export, Present, zoom and fit into one ⋯ menu (Pane600.dc.html). */
function TopBarMore({ boardOpen, onFit }: { boardOpen: boolean; onFit: () => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const items = () => [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    items()[0]?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const list = items();
        const at = list.indexOf(document.activeElement as HTMLElement);
        const next = event.key === 'ArrowDown' ? at + 1 : at - 1;
        list[(next + list.length) % list.length]?.focus();
      }
    };
    const onDown = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, [open]);
  const run = (action: () => void) => () => {
    setOpen(false);
    action();
  };
  return (
    <div class="top-bar-more" ref={root}>
      <button
        ref={trigger}
        type="button"
        class="top-bar-btn"
        aria-label="More: export, present, zoom, fit"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        ⋯
      </button>
      {open && (
        <div class="toolbar-menu top-bar-more-menu" role="menu">
          {boardOpen && votingAvailable.value && (
            <button role="menuitem" class="toolbar-menu-item" onClick={run(openVoting)}>
              Voting
            </button>
          )}
          {boardOpen && isBoxWorkbench() && (
            <button role="menuitem" class="toolbar-menu-item" onClick={run(openComments)}>
              Comments
            </button>
          )}
          {boardOpen && (
            <button type="button" role="menuitem" class="toolbar-menu-item" onClick={run(exportBoard)}>
              Export board
            </button>
          )}
          {boardOpen && (
            <BarHint id="present-menu-hint" label="Present board" body={PRESENT_DESCRIPTION}>
              <button
                type="button"
                role="menuitem"
                class="toolbar-menu-item"
                aria-describedby="present-menu-hint"
                onClick={run(() => void startPresentation())}
              >
                Present board
              </button>
            </BarHint>
          )}
          <button type="button" role="menuitem" class="toolbar-menu-item" onClick={run(() => zoomByFactor(1.25))}>
            Zoom in
          </button>
          <button type="button" role="menuitem" class="toolbar-menu-item" onClick={run(() => zoomByFactor(1 / 1.25))}>
            Zoom out
          </button>
          <button
            type="button"
            role="menuitem"
            class="toolbar-menu-item"
            onClick={run(() => animateViewport({ x: 0, y: 0, scale: 1 }, 250))}
          >
            Reset zoom
          </button>
          <button type="button" role="menuitem" class="toolbar-menu-item" onClick={run(onFit)}>
            Fit all
          </button>
        </div>
      )}
    </div>
  );
}
