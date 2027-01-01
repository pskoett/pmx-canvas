import { useRef, useState } from 'preact/hooks';
import { desktop } from '../../shared/desktop.js';
import { BarHint } from './BarHint';
import { IconSteer, IconClose } from '../icons';
import { nodes, toggleContextPin } from '../state/canvas-store';
import { activeContextPinnedNodeIds } from '../state/knowledge-store';
import { activeSession, steerableAgents, steerableSessionCount } from '../state/presence-store';
import { handoffPlan, pausedHandoffs, sendSteering } from '../state/session-store';
import { activeBoardId } from '../state/boards-store';
import { askBoardChat, boardAction, hasBoardChat, requestJson } from '../state/intent-bridge';
import { modChord } from '../utils/platform';
import { ChoiceMenu } from './ChoiceMenu';
import { agentSessionsEnabled } from '../state/workspace-settings';
import { isBoxWorkbench } from '../state/workbench-transport';
import { myBoxAgents } from '../state/box-agents';
import { useChromeHeight } from './use-chrome-height';

/**
 * Command bar (rail-chrome-v2 phase 5): the human's steering surface while a
 * session is attached — the design's floating composer, centered at the
 * bottom of the canvas region. Above it, the pinned context as blue chips
 * (× unpins — the same pin the node's own control toggles); the composer row
 * posts an AX steering message to the session. What is in the agent's
 * context is summarised in the top bar's context chip (`ContextChip`).
 */
export function CommandBar({ active = true }: { active?: boolean }) {
  const pinnedIds = [...activeContextPinnedNodeIds.value];
  const nodeMap = nodes.value;
  // A Box steers only the agents its sender started, without the local sessions beta, and never broadcasts.
  const box = isBoxWorkbench();
  const handoff = handoffPlan.value;
  const direct = hasBoardChat();
  const enabled = agentSessionsEnabled.value || box || direct;
  const [ordinaryDraft, setOrdinaryDraft] = useState('');
  const draft = handoff?.text ?? ordinaryDraft;
  const visible = active || !!draft;
  const barRef = useChromeHeight('--command-bar-height', visible);
  const setDraft = (text: string) => {
    if (handoff) handoffPlan.value = { ...handoff, text, edited: true, status: undefined };
    else setOrdinaryDraft(text);
  };
  const stale =
    !!handoff &&
    (activeBoardId.value !== handoff.board ||
      !nodeMap.has(handoff.id) ||
      (nodeMap.get(handoff.id)?.contentRevision ?? 0) !== handoff.revision);
  const [sending, setSending] = useState(false);
  const [ordinaryStatus, setOrdinaryStatus] = useState('');
  const status = handoff ? handoff.status : ordinaryStatus;
  const [sent, setSent] = useState<SentSteer | null>(null);
  const attempt = useRef<{ target: string; message: string; requestId: string }>();
  // Bind a draft to the agent, not its session. A reconnect may change the session, never the recipient.
  // In the Mac app Pi means the board's linked chat, so another local session of it gets no second row.
  const agents = box
    ? myBoxAgents.value
    : direct
      ? [
          {
            value: 'pmx:board-chat',
            label: 'Pi',
            target: 'pmx:board-chat',
            attached: true,
            steerable: true,
            pendingSteers: 0,
            polling: false,
          },
          ...steerableAgents.value.filter((a) => a.value !== 'Pi'),
        ]
      : steerableAgents.value;
  const disconnected = !!handoff && !agents.some((a) => a.steerable);
  const [ordinaryTarget, setOrdinaryTarget] = useState<string | null>(direct ? 'pmx:board-chat' : null);
  const [ordinaryAudience, setOrdinaryAudience] = useState<string>();
  if (!visible) return null;
  const target = handoff ? (handoff.target ?? (direct ? 'pmx:board-chat' : null)) : ordinaryTarget;
  const audience = handoff ? handoff.audience : ordinaryAudience;
  const changedChat = () => !!draft && target === 'pmx:board-chat' && audience !== desktop().audience;
  const selected = changedChat() ? undefined : agents.find((agent) => agent.value === target && agent.steerable);
  const missing = !!draft && !!target && !selected;
  const allowBroadcast = !box && !direct && !handoff;
  // The picker only earns its place when the roster offers a real choice or
  // real information: two or more rows. A LONE steerable agent needs no
  // dropdown — steers auto-address it (the placeholder names it), which also
  // keeps stale broadcasts from leaking to agents that join later.
  // One agent with several local sessions keeps it, so a broadcast to all of them stays on offer.
  const showPicker =
    !!handoff ||
    agents.length >= 2 ||
    (!box && !direct && steerableSessionCount.value >= 2) ||
    missing ||
    (!!draft && (target === '' || (box && !selected)));
  const soloTarget = !showPicker && agents.length === 1 && agents[0]!.steerable ? agents[0]! : null;
  // The only agent stays addressed unless the person picks All agents (''), even with several sessions.
  const onlyAgent =
    !missing && !box && !handoff && target !== '' && agents.length === 1 && agents[0]!.steerable ? agents[0]! : null;
  const effective = showPicker ? (selected ?? onlyAgent) : soloTarget;
  const effectiveTarget = effective?.value ?? null;
  const blocked =
    !enabled || !draft.trim() || sending || stale || missing || ((box || !!handoff || direct) && !effectiveTarget);

  const closeHandoff = () => {
    handoffPlan.value = null;
  };

  const submit = async () => {
    const message = draft.trim();
    if (blocked) return;
    // The native chat picker can change the recipient without rerendering the workbench.
    if (changedChat()) {
      const status = 'Chat changed. Choose an agent before sending.';
      if (handoff) handoffPlan.value = { ...handoff, status };
      else setOrdinaryStatus(status);
      return;
    }
    setSending(true);
    let ok: boolean;
    let receipt = '';
    if (effectiveTarget && box && document.documentElement.hasAttribute('data-task-sessions')) {
      const target = `${activeBoardId.value}:${effectiveTarget}`;
      if (attempt.current?.target !== target || attempt.current.message !== message)
        attempt.current = { target, message, requestId: crypto.randomUUID() };
      const result = await requestJson<{
        messageId: string;
        state: 'queued' | 'claimed' | 'received' | 'cancelled';
      } | null>('sendSteering', '/agent/steer', null, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          boardId: activeBoardId.value,
          provider: effectiveTarget,
          message,
          requestId: attempt.current.requestId,
        }),
      });
      ok = result?.state === 'queued' || result?.state === 'claimed' || result?.state === 'received';
      if (ok) {
        setSent({ id: result!.messageId, agent: effectiveTarget, state: result!.state, roster: myBoxAgents.value });
        attempt.current = undefined;
      } else if (result?.state === 'cancelled') {
        // Only a retry can find this: the next Send is a new message.
        receipt = `Cancelled: you ended the ${effectiveTarget} session it was sent to. Send again to start over.`;
        attempt.current = undefined;
      } else receipt = 'Not confirmed. Check your connection and try again.';
    } else if (effectiveTarget === 'pmx:board-chat') {
      ok = await boardAction('command', handoff?.id ?? '').send(message, (id) =>
        askBoardChat(message, handoff?.board, undefined, id, audience),
      );
      receipt = ok ? 'Sent to Pi.' : 'Check Chat before retrying.';
    } else {
      ok = await sendSteering(message, effective?.target, handoff?.board);
      if (handoff)
        receipt = ok
          ? 'Saved to the Canvas inbox. Host pickup unconfirmed.'
          : 'Delivery unconfirmed. Check the inbox before sending again.';
    }
    setSending(false);
    if (!handoff) {
      setOrdinaryStatus(receipt);
      if (ok) setDraft('');
    } else if (handoffPlan.peek() === handoff) {
      handoffPlan.value = { ...handoff, status: receipt, ...(ok && { text: '', edited: false }) };
    }
  };

  return (
    <div
      ref={barRef}
      class={`command-bar${handoff ? ' command-bar-handoff' : ''}`}
      data-testid="command-bar"
      hidden={!enabled}
      style={!enabled ? { display: 'none' } : undefined}
    >
      {pinnedIds.length > 0 && (
        <div class="command-bar-chips" aria-label="Pinned context">
          {pinnedIds.map((id) => {
            const node = nodeMap.get(id);
            const title =
              typeof node?.data.title === 'string' && node.data.title.trim() ? node.data.title : (node?.type ?? id);
            return (
              <span key={id} class="command-bar-chip" data-node-id={id}>
                <span class="command-bar-chip-label">{title}</span>
                <BarHint label="Remove from context" side="up">
                  <button
                    type="button"
                    class="command-bar-chip-unpin"
                    aria-label={`Unpin ${title}`}
                    onClick={() => toggleContextPin(id)}
                  >
                    <IconClose size={14} />
                  </button>
                </BarHint>
              </span>
            );
          })}
          <span class="command-bar-chips-note">in agent context</span>
        </div>
      )}
      {handoff && (
        <div class="command-bar-chips">
          <span>
            {handoff.edited && <strong>Edited draft · </strong>}
            {stale
              ? 'Plan changed. Copy any edits before discarding this draft.'
              : disconnected
                ? !box && !activeSession.value
                  ? 'No agent connected. Use Start agent session above, then connect an agent.'
                  : 'No agent can receive this yet. Connect an agent with an inbox.'
                : 'Choose an agent and review the message before sending.'}
          </span>
          {handoff.edited && !stale && (
            <button
              type="button"
              disabled={sending}
              onClick={() => {
                pausedHandoffs.value = new Map(pausedHandoffs.peek()).set(handoff.id, {
                  ...handoff,
                  target: undefined,
                  status: undefined,
                });
                closeHandoff();
              }}
            >
              Keep draft in tab
            </button>
          )}
          <button type="button" disabled={sending} onClick={closeHandoff}>
            {stale || handoff.edited ? 'Discard draft' : 'Close handoff'}
          </button>
        </div>
      )}
      <div class="command-bar-composer">
        <IconSteer size={15} class="command-bar-icon" />
        {showPicker && !disconnected && (
          <ChoiceMenu
            className="command-bar-target"
            label="Steer which agent"
            value={missing ? 'pmx:choose-agent' : (effectiveTarget ?? '')}
            above
            onChange={(value) => {
              if (sending) return;
              if (handoff)
                handoffPlan.value = { ...handoff, target: value, audience: desktop().audience, status: undefined };
              else {
                setOrdinaryTarget(value);
                setOrdinaryAudience(desktop().audience);
                setOrdinaryStatus('');
              }
            }}
            options={[
              ...(missing || handoff || direct
                ? [{ value: missing ? 'pmx:choose-agent' : '', label: 'Choose agent', disabled: true }]
                : []),
              ...(allowBroadcast ? [{ value: '', label: 'All agents' }] : []),
              ...agents.map((agent) => {
                // Pump health at the point of choice: unclaimed steers already
                // sitting in this agent's queue (a growing number means its loop
                // is not polling), and proof-of-polling when its consumer key
                // claimed recently — attached alone doesn't mean anyone reads
                // the inbox.
                const queued = agent.pendingSteers && agent.pendingSteers > 0 ? ` · ${agent.pendingSteers} queued` : '';
                const polling = agent.polling ? (box ? ' · Listening' : ' · polling') : '';
                return {
                  value: agent.value,
                  disabled: !agent.steerable,
                  label: agent.attached
                    ? `${agent.label}${polling}${queued}`
                    : agent.steerable
                      ? `${agent.label} · writer${polling}${queued}`
                      : `${agent.label} · no inbox`,
                };
              }),
            ]}
          />
        )}
        {handoff ? (
          <textarea
            class="command-bar-input"
            aria-label="Steer the agent"
            rows={3}
            value={draft}
            disabled={sending || stale}
            onInput={(e) => setDraft(e.currentTarget.value)}
          />
        ) : (
          <input
            class="command-bar-input"
            type="text"
            value={draft}
            placeholder={
              box && effective?.polling
                ? `Steer ${effective.label} · Listening`
                : `Steer ${effective?.label ?? 'the agent'}, or ${modChord('K')} to search the board…`
            }
            aria-label="Steer the agent"
            disabled={sending || stale}
            onInput={(e) => {
              if (!draft) {
                setOrdinaryTarget(effectiveTarget ?? (box || direct ? null : ''));
                setOrdinaryAudience(desktop().audience);
              }
              setDraft((e.target as HTMLInputElement).value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void submit();
              }
            }}
          />
        )}
        <button type="button" class="command-bar-send" disabled={blocked} onClick={() => void submit()}>
          {sending ? 'Sending…' : handoff && effective ? `Send to ${effective.label}` : 'Send'}
        </button>
      </div>
      {status ? (
        <span class="command-bar-chips-note" role="status">
          {status}
        </span>
      ) : (
        box && !handoff && <SteerProgress target={effectiveTarget} sent={sent} />
      )}
    </div>
  );
}

type SentSteer = {
  id: string;
  agent: string;
  state: 'queued' | 'claimed' | 'received' | 'cancelled';
  roster: typeof myBoxAgents.value;
};
/** Pickup is not an acknowledgement, and neither is a result. */
function SteerProgress({ target, sent }: { target: string | null; sent: SentSteer | null }) {
  const [copied, setCopied] = useState('');
  const agents = myBoxAgents.value;
  const waiting = agents.find((a) => a.value === target && a.followUp && a.pendingSteers);
  const recipient = agents.find((a) => a.value === sent?.agent && a.latest);
  // The send response bridges only the first poll. A missing history entry is not a queued message.
  const receipt = recipient?.latest?.find((m) => m.id === sent?.id);
  const state = receipt?.state ?? (agents === sent?.roster ? sent.state : undefined);
  const count = waiting?.pendingSteers ?? 0;
  const text = waiting
    ? waiting.idle
      ? `Queued for ${waiting.label}. ${waiting.label} is idle. Resume the agent to pick this up.`
      : `${count === 1 ? 'Queued' : `${count} messages queued`} for ${waiting.label}.`
    : recipient &&
      state &&
      (state === 'cancelled'
        ? `Your message was cancelled when you ended ${recipient.label}’s session.`
        : state === 'received'
          ? `Received by ${recipient.label}.`
          : state === 'claimed'
            ? `Picked up by ${recipient.label}, not confirmed.`
            : `Queued for ${recipient.label}.`);
  if (!text) return null;
  return (
    <span class={`command-bar-chips-note${waiting ? ' is-waiting' : ''}`} role="status">
      {text}
      {waiting?.idle && (
        <button
          type="button"
          class="command-bar-copy"
          onClick={() =>
            void navigator.clipboard.writeText(waiting.followUp!).then(
              () => setCopied('Copied'),
              () => setCopied('Copy failed'),
            )
          }
          onBlur={() => setCopied('')}
        >
          {copied || 'Copy prompt'}
        </button>
      )}
    </span>
  );
}
