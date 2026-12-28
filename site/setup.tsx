import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { IconArrowLeft, IconChevronRight, IconClose, IconNodeResponse } from '../src/client/icons.js';
import { estimate, pounds } from './boards.js';

// Keep the same installation instructions with and without JavaScript.
export const setupMessage = document.querySelector('.setup .copy-line p')!.textContent!;

export function CopyMessage({ text }: { text: string }) {
  const message = useRef<HTMLParagraphElement>(null);
  const [label, setLabel] = useState('Copy');

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setLabel('Copied');
    } catch {
      if (!message.current) return;
      window.getSelection()?.selectAllChildren(message.current);
      setLabel('Copy manually');
    }
    setTimeout(() => setLabel('Copy'), 2500);
  }

  return (
    <>
      <p ref={message}>{text}</p>
      <button type="button" aria-live="polite" onClick={copy}>
        {label}
      </button>
    </>
  );
}

const routes = [
  ['project', 'In a project', 'For example, Amp in an orb, Claude Code, Codex or GitHub Copilot.'],
  ['chat', 'In a chat app', 'ChatGPT, Claude or another app that can connect to a hosted board.'],
  ['connected', 'Already connected', 'My assistant can edit a PMX Canvas board.'],
] as const;

type Step = (typeof routes)[number][0] | 'ask';

export function SetupGuide({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const step = steps.at(-1);
  const { site, wood, roof, total } = estimate.value;
  const ground = site === 'Slope' ? 'the slope' : 'flat ground';
  const materials = `${wood.toLowerCase()} cladding and a ${roof.toLowerCase()} roof`;
  const project = step === 'project';
  const target = project
    ? setupMessage
    : 'Verify PMX Canvas is connected to the project folder or hosted address I give you. Match exactly one board by local name or linked ID. Check it’s empty and any thread binding matches its ID. Otherwise stop and ask me. Write only to that ID. Tell me the board’s exact name.';

  useLayoutEffect(() => dialog.current!.showModal(), []);
  useLayoutEffect(() => {
    heading.current!.focus({ preventScroll: true });
    dialog.current!.scrollTop = 0;
  }, [step]);

  return (
    <dialog class="setup-guide" ref={dialog} aria-labelledby="guide-title" onClose={onClose}>
      <div class="chat-bar">
        <IconNodeResponse size={19} />
        <strong id="guide-title">Try with your AI</strong>
        <button type="button" aria-label="Close guide" onClick={() => dialog.current!.close()}>
          <IconClose />
        </button>
      </div>
      <div class="chat-body" key={step ?? 'choose'}>
        <div class="guide-estimate">
          <img width="90" height="60" src={site === 'Slope' ? './pine.webp' : './cabin.webp'} alt="" />
          <div>
            <strong>
              {pounds(total)} on {ground}
            </strong>
            <p>
              {wood} cladding · {roof.toLowerCase()} roof
            </p>
          </div>
        </div>
        <h3 ref={heading} tabIndex={-1}>
          {!step
            ? 'Where do you use your AI?'
            : step === 'chat'
              ? 'Connect a hosted board'
              : step === 'ask'
                ? 'Change the budget on your board'
                : 'Ask your AI to make two cards'}
        </h3>
        {!step ? (
          <>
            <p>
              Take this estimate to your own board. Change the budget, then ask your AI if you can still afford the
              cabin.
            </p>
            <div class="setup-routes">
              {routes.map(([id, name, detail]) => (
                <button type="button" key={id} onClick={() => setSteps([id])}>
                  <span>
                    <strong>{name}</strong>
                    {detail}
                  </span>
                  <IconChevronRight />
                </button>
              ))}
            </div>
          </>
        ) : step === 'chat' ? (
          <>
            <p>
              This demo can’t connect to your chat. Ask for an invitation to an empty board you can edit on a personal
              Amp Box, or set up your own Box.
            </p>
            <p>
              Sign in and choose <strong>Connect agent</strong>. To add another app, open <strong>New task</strong> or{' '}
              <strong>Resume draft</strong>, then <strong>Sessions &amp; setup</strong>. If you need permission, choose{' '}
              <strong>Share → Request access</strong>.
            </p>
            <p>
              Check the account before you approve. The app gets your permissions on every board you can access on that
              Box.
            </p>
            <p>
              <a href="./docs/#on-a-shared-board" target="_blank" rel="noopener">
                How to get a board and connect your app ↗
              </a>
            </p>
          </>
        ) : step === 'ask' ? (
          <>
            <p>
              Choose <strong>Edit</strong> on Budget. Replace £50,000 with your own number, then close the editor.
            </p>
            <p>
              Pin Budget and Estimate with <strong>Add to context</strong>. Send this in the same chat:
            </p>
            <div class="copy-line">
              <CopyMessage text="Can we afford the cabin if foundations cost £3,000 more? Read my pins on the same board. Verify its ID and that Budget and Estimate are both pinned. Otherwise stop and ask me. Use their latest values. Add a comparison beside them with my new budget, revised cost and difference. Link it to both." />
            </div>
            <p>Look at the comparison on your board. Did your assistant use the new budget?</p>
          </>
        ) : (
          <>
            <p>
              {project
                ? 'Send this in your project chat. Review any install requests.'
                : 'Open an empty board you can edit. Send its name and full project folder path for a local board, or its address for a hosted board. Never send invitation or sign-in links.'}
            </p>
            <div class="copy-line">
              <CopyMessage
                text={`${target}\n\nAdd two editable, unpinned notes side by side:\nBudget: £50,000\nEstimate: ${pounds(total)} for a cabin on ${ground} with ${materials}.`}
              />
            </div>
            <p>
              {project && 'Open the link. '}
              If the board name in the top bar doesn’t match your AI’s reply, switch to that board from{' '}
              <strong>Home</strong>.{' '}
              <a href="./docs/#pick-an-assistant" target="_blank" rel="noopener">
                Setup help ↗
              </a>
            </p>
          </>
        )}
        {step && (
          <div class="guide-controls">
            <button type="button" onClick={() => setSteps(steps.slice(0, -1))}>
              <IconArrowLeft /> Back
            </button>
            {step === 'ask' ? (
              <button type="button" class="start" onClick={() => dialog.current!.close()}>
                Return to demo
              </button>
            ) : (
              <button
                type="button"
                class="start"
                onClick={() => setSteps([...steps, step === 'chat' ? 'connected' : 'ask'])}
              >
                {step === 'chat' ? 'I’m connected' : 'I see both cards'} →
              </button>
            )}
          </div>
        )}
      </div>
    </dialog>
  );
}
