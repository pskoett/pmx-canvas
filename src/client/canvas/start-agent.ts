import { showToast } from '../state/attention-bridge';
import { activeBoardId } from '../state/boards-store';
import { humanName } from '../state/human-store';
import { requestJson } from '../state/intent-bridge';
import { boxBoard, isBoxWorkbench } from '../state/workbench-transport';
import { askText } from './TextPrompt';
import { h } from 'preact';
import { desktop } from '../../shared/desktop.js';

// Desktop boards already have Pi Chat in the rail.
export const showAgentLauncher = !desktop().embedded;

interface LaunchResult {
  ok: boolean;
  error?: string;
  mode?: 'local' | 'hosted';
  threadUrl?: string;
  launchUrl?: string;
  label?: string;
  writer?: string;
  role?: string;
}

/**
 * Start an Amp thread on the clicker's own Amp account with the selected cards
 * as its task. Locally the canvas runs their `amp` CLI; on a Box it opens
 * ampcode.com's composer prefilled, so they send it from their own session.
 */
export async function startAmpAgent(nodeIds: string[]): Promise<void> {
  if (document.documentElement.hasAttribute('data-task-sessions')) {
    window.dispatchEvent(new CustomEvent('pmx-task-session', { detail: { nodeIds } }));
    return;
  }
  const box = isBoxWorkbench();
  let client = 'amp';
  const instruction = await askText(box ? 'Start an Amp agent' : 'Start an agent', 'What should the agent do?', {
    confirm: 'Start agent',
    maxLength: 4000,
    accessory: box
      ? undefined
      : h(
          'label',
          {},
          'Client ',
          h(
            'select',
            {
              onChange: (e: { currentTarget: HTMLSelectElement }) => {
                client = e.currentTarget.value;
              },
            },
            [
              ['amp', 'Amp'],
              ['copilot', 'GitHub Copilot'],
              ['claude', 'Claude Code'],
            ].map(([value, label]) => h('option', { value }, label)),
          ),
        ),
    description: `${nodeIds.length ? `${nodeIds.length} selected card${nodeIds.length === 1 ? ' becomes' : 's become'} its task. ` : ''}It runs on your own ${box ? 'Amp account with your access to this board' : 'CLI login'}.`,
  });
  if (!instruction) return;
  const body = JSON.stringify({
    instruction,
    nodeIds,
    boardId: activeBoardId.value,
    startedBy: humanName.value,
  });
  const result = await requestJson<LaunchResult>(
    'startAmpAgent',
    box ? '/agent/start' : `/api/canvas/agents/${client}`,
    { ok: false, error: 'Canvas unavailable.' },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(box ? { 'x-pmx-board': boxBoard() ?? '' } : {}) },
      body,
    },
  );
  if (!result.ok) {
    showToast('remove', 'Agent not started', result.error ?? 'Try again.');
    return;
  }
  if (result.launchUrl) {
    // The confirm click's activation still covers this open; a blocked popup falls back to the toast.
    const opened = window.open(result.launchUrl, '_blank');
    if (opened) opened.opener = null;
    showToast(
      'context',
      opened ? 'Send the prompt in Amp to start your agent' : 'Allow pop-ups to open Amp',
      `It acts with your ${result.role ?? ''} access and connects as ${result.writer ?? 'an agent'}.`,
      nodeIds,
    );
    return;
  }
  showToast('context', `Started ${result.label ?? 'Amp agent'}`, result.threadUrl ?? '', nodeIds);
  if (result.threadUrl) window.open(result.threadUrl, '_blank', 'noopener');
}
