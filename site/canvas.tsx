import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { CanvasViewport } from '../src/client/canvas/CanvasViewport.js';
import { EdgeHint } from '../src/client/canvas/EdgeLayer.js';
import { ExpandedNodeOverlay } from '../src/client/canvas/ExpandedNodeOverlay.js';
import { Minimap } from '../src/client/canvas/Minimap.js';
import { registerCanvasArea } from '../src/client/canvas/canvas-area.js';
import {
  IconClose,
  IconCursorTool,
  IconFitAll,
  IconNodeResponse,
  IconPin,
  IconRefresh,
  IconZoomIn,
  IconZoomOut,
} from '../src/client/icons.js';
import {
  animateViewport,
  bringToFront,
  collapseExpandedNode,
  edges,
  expandedNodeId,
  nodes,
  selectNodes,
  setViewport,
  spacePanHeld,
  toggleContextPin,
  updateNode,
  viewport,
} from '../src/client/state/canvas-store.js';
import { otherHumans } from '../src/client/state/human-store.js';
import { agentPresences } from '../src/client/state/presence-store.js';
import {
  areaLabels,
  areas,
  boardLayout,
  cabin,
  estimate,
  keepPine,
  openBoard,
  pounds,
  priced,
  promptReady,
  scenario,
  sendPrompt,
} from './boards.js';
import { building, draft, finishTurn, narrow, onAssistantArrival, onStoryImage, opening, reduced } from './playback.js';
import { SetupGuide } from './setup.js';

function interrupt(event: Event) {
  // Leave Skip build in place until its own click, including a keyboard click.
  if (building.peek() && (event.target as Element).closest('.guide-action button')) return;
  finishTurn();
}

export function CanvasDemo() {
  const stage = useRef<HTMLDivElement>(null);
  const chat = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; x: number; y: number } | null>(null);
  const [area, setArea] = useState(0);
  const [guideOpen, setGuideOpen] = useState(false);
  const [size, resize] = useState({ width: 0, height: 0 });
  const { width, height } = size;
  const { total, balance, csv } = estimate.value;
  const project = cabin.value;
  const revealed = priced.value;
  const onSlope = keepPine.value;
  const ready = promptReady.value;
  const detail = expandedNodeId.value;
  const illustrated = draft.value === 'answer';
  const build = building.value;

  function visit(index: number, duration = 220) {
    if (narrow.matches && index === -1) index = 0;
    setArea(index);
    if (narrow.matches) {
      // The workbench gives a gesture to the model only when its card is selected.
      selectNodes(index === 1 ? ['model'] : []);
      if (duration) stage.current?.scrollIntoView({ block: 'start' });
      return;
    }
    // Frame the finished board, including the headings that arrive after the zoom.
    const overview = index === -1;
    const step = building.peek();
    const plan = step ? boardLayout().nodes : [...nodes.peek().values()];
    const boxes = plan
      .filter((card) => overview || card.data.area === index)
      .map(({ position, size }) => ({ ...position, ...size }));
    if (step?.wide && overview) boxes.push(...areaLabels.map((label) => label.bounds));
    const x = Math.min(...boxes.map((b) => b.x));
    const y = Math.min(...boxes.map((b) => b.y));
    const w = Math.max(...boxes.map((b) => b.x + b.width)) - x;
    const h = Math.max(...boxes.map((b) => b.y + b.height)) - y;
    // Names above the cards and link labels below the overview stay screen-sized.
    const top = 32;
    const bottom = overview ? 32 : 16;
    const fit = Math.min((width - 72) / w, (height - top - bottom) / h, 1.55);
    const scale = draft.peek() === 'answer' ? fit * 0.92 : fit;
    animateViewport(
      {
        x: (width - w * scale) / 2 - x * scale,
        y: Math.max(top, (height - h * scale) / 2) - y * scale,
        scale,
      },
      reduced.matches ? 0 : duration,
    );
  }

  function choose(name: 'meet' | 'cabin') {
    if (project !== (name === 'cabin')) openBoard(name);
    visit(0, 0);
    history.replaceState(null, '', name === 'cabin' ? '#cabin' : '#top');
    if (narrow.matches) window.scrollTo(0, 0);
  }

  useLayoutEffect(() => {
    const element = stage.current!;
    registerCanvasArea(element);
    const measure = () => resize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    window.addEventListener('resize', measure);
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && expandedNodeId.peek()) collapseExpandedNode();
    };
    window.addEventListener('keydown', close);
    reduced.addEventListener('change', finishTurn);
    narrow.addEventListener('change', finishTurn);
    return () => {
      window.removeEventListener('resize', measure);
      registerCanvasArea(null);
      window.removeEventListener('keydown', close);
      reduced.removeEventListener('change', finishTurn);
      narrow.removeEventListener('change', finishTurn);
      finishTurn();
    };
  }, []);

  useLayoutEffect(() => {
    if (width && height) visit(area, 0);
  }, [width, height]);

  useLayoutEffect(() => {
    // An interrupted opening leaves the camera under the visitor’s control.
    if (!illustrated && opening.peek()) visit(0, 850);
  }, [illustrated]);

  useLayoutEffect(() => {
    if (build?.wide) visit(-1, 850);
    else if (build && area === -1) visit(0, 850);
  }, [build?.wide]);

  // Keep keyboard navigation inside the visible part of the infinite canvas.
  // On narrow screens the same cards flow in reading order, one area at a time.
  useLayoutEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) (entry.target as HTMLElement).inert = !entry.isIntersecting;
      },
      { root: stage.current },
    );
    for (const card of stage.current!.querySelectorAll<HTMLElement>('[data-node-id]')) {
      const owner = card.closest<HTMLElement>('.canvas-node-owner');
      if (!owner) continue;
      if (card.dataset.nodeId === 'story') {
        owner.inert = true;
        continue;
      }
      owner.classList.toggle('elsewhere', nodes.peek().get(card.dataset.nodeId!)?.data.area !== area);
      observer.observe(owner);
    }
    return () => observer.disconnect();
  }, [area, detail, project, revealed, onSlope, illustrated, build]);

  // Preview a new pin, not a saved one when returning to a board.
  const previousBoard = useRef(project);
  useLayoutEffect(() => {
    if (ready && previousBoard.current === project) {
      if (expandedNodeId.peek()) collapseExpandedNode();
      chat.current?.showPopover();
    }
    previousBoard.current = project;
  }, [ready, project]);

  // On phones bring the estimate and the next action into view together.
  const previousReply = useRef(false);
  useLayoutEffect(() => {
    const on = project ? onSlope : revealed;
    if (narrow.matches && on && !previousReply.current && area === 0) {
      stage.current?.parentElement?.scrollIntoView({ block: 'end' });
    }
    previousReply.current = on;
  }, [project, onSlope, revealed]);

  function zoom(by: number) {
    const v = viewport.peek();
    const scale = Math.min(3, Math.max(0.15, v.scale * by));
    // The workbench fills a window. This one lives between two rows of controls.
    animateViewport(
      {
        x: width / 2 + ((v.x - width / 2) * scale) / v.scale,
        y: height / 2 + ((v.y - height / 2) * scale) / v.scale,
        scale,
      },
      reduced.matches ? 0 : 150,
    );
  }

  const prompt = project
    ? 'Read my pins. Sketch a way to keep the pine and update the estimate on the board.'
    : 'Read my pins. What would this cabin cost? Add a breakdown and a calculator to the board.';
  const ask = ready ? (
    <>
      {project ? 'Anna’s note' : 'Budget'} pinned.
      <button type="button" popovertarget="agent-chat" popovertargetaction="show">
        <IconNodeResponse size={17} /> Open agent chat
      </button>
    </>
  ) : (
    <>
      {project ? 'Can you keep the pine and stay on budget?' : 'Start with the budget card'}
      <button type="button" class="pin-note" onClick={() => toggleContextPin(project ? 'note' : 'budget')}>
        <IconPin size={16} /> {project ? 'Pin Anna’s note' : 'Pin budget'}
      </button>
    </>
  );
  const tryAI = (
    <button key="guide" type="button" class="try-ai" aria-haspopup="dialog" onClick={() => setGuideOpen(true)}>
      <IconNodeResponse size={17} /> Try with your AI
    </button>
  );
  // Finishing on pointerdown must not turn the same click into a board switch.
  const introduction = revealed ? (
    <>
      {tryAI}
      <button key="project" type="button" onClick={() => choose('cabin')}>
        Open the full project →
      </button>
    </>
  ) : draft.value === 'budget' ? (
    <>
      Your AI is reading your pins…{' '}
      <button type="button" onClick={finishTurn}>
        Show estimate →
      </button>
    </>
  ) : (
    ask
  );
  const siteChoice =
    draft.value === 'pine' ? (
      <>Your AI is revising the plan…</>
    ) : scenario.value ? (
      <>
        {tryAI}
        <button type="button" onClick={() => (scenario.value = onSlope ? 'flat' : 'slope')}>
          {onSlope ? 'Try flat ground' : 'Try the slope'} →
        </button>
      </>
    ) : (
      ask
    );
  const guidance = [
    siteChoice,
    <>
      Drag the cabin to turn it.{' '}
      <button type="button" onClick={() => visit(2)}>
        Change materials →
      </button>
    </>,
    <>
      Try another timber or roof.{' '}
      <button type="button" onClick={() => visit(1)}>
        See it in 3D →
      </button>
    </>,
    <>
      Sample costs, from foundations to deck.{' '}
      <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`} download="cabin-budget.csv">
        Download CSV ↓
      </a>
    </>,
    siteChoice,
    <>
      Check what’s due each month.{' '}
      <button type="button" onClick={() => visit(3)}>
        See the forecast →
      </button>
    </>,
  ];
  return (
    <section
      class="showcase"
      aria-label="Explore PMX Canvas"
      onPointerDownCapture={interrupt}
      onKeyDownCapture={interrupt}
    >
      <div class="demo-bar">
        <div class="switcher" role="group" aria-label="Demo boards">
          <button type="button" aria-pressed={!project} onClick={() => choose('meet')}>
            Meet PMX Canvas
          </button>
          <button type="button" aria-pressed={project} onClick={() => choose('cabin')}>
            Build a cabin
          </button>
        </div>
        <div class="guide-action" aria-live="polite">
          {build ? (
            <>
              You asked in chat: “Plan a cabin from our pins.”
              <button
                key="skip"
                type="button"
                onClick={() => {
                  finishTurn();
                  visit(0);
                }}
              >
                Skip build →
              </button>
            </>
          ) : project ? (
            (guidance[area] ?? (
              <button type="button" onClick={() => visit(0)}>
                Back to the cabin →
              </button>
            ))
          ) : (
            introduction
          )}
        </div>
        <div class="sample">
          <div class="collaborators">
            {otherHumans.value.map((person) => (
              <span key={person.clientId} class="guest">
                <IconCursorTool /> {person.name}
              </span>
            ))}
            {agentPresences.value.map((agent) => (
              <span key={agent.sessionId}>
                <IconCursorTool /> {agent.label}
              </span>
            ))}
          </div>
          Demo · prepared replies
        </div>
        <button
          type="button"
          class="reset"
          onClick={() => {
            openBoard(project ? 'cabin' : 'meet', true);
            visit(0, project ? 220 : 0);
          }}
        >
          <IconRefresh size={15} /> Reset
        </button>
      </div>
      <div
        ref={stage}
        class="stage canvas-region"
        data-illustrated={illustrated || undefined}
        data-building={!!build || undefined}
        onLoadCapture={onStoryImage}
        onErrorCapture={onStoryImage}
        onAnimationEnd={onAssistantArrival}
        onWheelCapture={(e) => {
          finishTurn();
          if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
        }}
        onPointerDownCapture={(e) => {
          const target = e.target as Element;
          // In the stacked layout a swipe scrolls the page. Only the 3D viewer needs the gesture.
          const swipe = narrow.matches && e.pointerType === 'touch' && !target.matches('.attachment-model');
          const pin = target.closest<HTMLButtonElement>('.ctx-pin-btn');
          if (swipe || pin) {
            // A click on a keyboard-focused pin otherwise leaves its tip over the card.
            pin?.blur();
            e.stopPropagation();
            return;
          }
          if (e.pointerType === 'touch' || narrow.matches || e.button !== 0) return;
          if (target.classList.contains('canvas-viewport')) spacePanHeld.value = true;
          // Read mode keeps server-backed edits off. Let visitors rearrange cards locally.
          if (!target.closest('.node-titlebar') || target.closest('button, input, a')) return;
          const id = target.closest<HTMLElement>('[data-node-id]')!.dataset.nodeId!;
          const { position } = nodes.peek().get(id)!;
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          bringToFront(id, false);
          drag.current = {
            id,
            x: position.x - e.clientX / viewport.peek().scale,
            y: position.y - e.clientY / viewport.peek().scale,
          };
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          const { id, x, y } = drag.current;
          const { scale } = viewport.peek();
          updateNode(id, { position: { x: x + e.clientX / scale, y: y + e.clientY / scale } });
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onPointerUpCapture={() => {
          spacePanHeld.value = false;
        }}
        onPointerCancelCapture={() => {
          spacePanHeld.value = false;
        }}
      >
        <CanvasViewport />
        <EdgeHint />
      </div>
      <div class="locations">
        <div class="tools">
          <button type="button" aria-label="Zoom out" onClick={() => zoom(0.8)}>
            <IconZoomOut />
          </button>
          <span>{Math.round(viewport.value.scale * 100)}%</span>
          <button type="button" aria-label="Zoom in" onClick={() => zoom(1.25)}>
            <IconZoomIn />
          </button>
          <button type="button" onClick={() => visit(-1)}>
            <IconFitAll size={16} /> Fit all
          </button>
        </div>
        {project ? (
          <div class="switcher" role="group" aria-label="Explore the board">
            {areas.map(({ name }, i) => (
              <button key={name} type="button" aria-pressed={area === i} onClick={() => visit(i)}>
                {name}
              </button>
            ))}
          </div>
        ) : (
          <div class="demo-hint">
            <span>Drag a card by its title or drag the canvas to move around.</span> <a href="#how">How it works ↓</a>
          </div>
        )}
        <div class="map">
          {(revealed || (project && nodes.value.has('estimate'))) && (
            <div aria-live="polite" aria-atomic="true">
              <strong>{pounds(total)}</strong> {balance}
            </div>
          )}
          <div class="overview">
            <Minimap
              nodes={nodes}
              edges={edges}
              viewport={viewport}
              containerWidth={width}
              containerHeight={height}
              onNavigate={(x, y) => setViewport({ x, y })}
            />
          </div>
        </div>
      </div>
      <ExpandedNodeOverlay />
      {guideOpen && <SetupGuide onClose={() => setGuideOpen(false)} />}
      {ready && (
        <div
          id="agent-chat"
          key={project ? 'cabin' : 'meet'}
          ref={chat}
          popover="auto"
          role="dialog"
          aria-labelledby="chat-title"
          aria-describedby="demo-prompt"
        >
          <div class="chat-bar">
            <IconNodeResponse size={19} />
            <span id="chat-title">
              <strong>Agent via MCP</strong> (ChatGPT, Claude, Amp, etc.)
            </span>
            <button type="button" aria-label="Close chat" popovertarget="agent-chat" popovertargetaction="hide">
              <IconClose size={16} />
            </button>
          </div>
          <div class="chat-body">
            <h3>Now ask in your assistant’s app</h3>
            <p>Pinning selects the cards. Sending a prompt starts the work.</p>
            <div class="composer">
              <p id="demo-prompt">
                {Array.from(prompt, (letter, i) => (
                  <span key={i} style={{ animationDelay: `${220 + i * 32}ms` }}>
                    {letter}
                  </span>
                ))}
              </p>
              <div>
                Demo only. Nothing is sent.
                <button
                  type="button"
                  class="start"
                  autoFocus
                  onKeyDown={(e) => {
                    // A held Enter on the pin must not also send the prompt.
                    if (e.key === 'Enter' && e.repeat) e.preventDefault();
                  }}
                  onClick={sendPrompt}
                >
                  Send prompt <span aria-hidden="true">↑</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
