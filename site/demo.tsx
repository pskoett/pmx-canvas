import { type ComponentChildren, render } from 'preact';
import { useState } from 'preact/hooks';
import { GLYPHS } from '../src/client/canvas/NodeContextMark.js';
import {
  getNodeIcon,
  IconArrange,
  IconMinimap,
  IconNodeGraph,
  IconNodeImage,
  IconNodeStatus,
  IconPen,
  IconPin,
} from '../src/client/icons.js';
import { pounds, startDemo } from './boards.js';
import { CanvasDemo } from './canvas.js';

function CardTitle({ type, title, children }: { type: string; title: string; children?: ComponentChildren }) {
  const Icon = getNodeIcon(type);
  return (
    <div class="node-titlebar">
      <span class="node-type-icon">
        <Icon size={17} />
      </span>
      <span class="node-title">{title}</span>
      {children}
    </div>
  );
}

function Choice({
  label,
  yes,
  choose,
  result,
}: {
  label: string;
  yes: boolean | null;
  choose: (value: boolean) => void;
  result: string;
}) {
  return (
    <div class="choice" role="group" aria-label={label}>
      <strong class={yes === null ? '' : 'route'}>{label}</strong>
      <span class={`across ${yes === true ? 'route' : ''}`}>
        <button type="button" disabled={yes === null} aria-pressed={yes === true} onClick={() => choose(true)}>
          Yes
        </button>
      </span>
      <span class={`outcome ${yes === true ? 'route' : ''}`}>{result}</span>
      <span class={`down ${yes === false ? 'route' : ''}`}>
        <button type="button" disabled={yes === null} aria-pressed={yes === false} onClick={() => choose(false)}>
          No
        </button>
      </span>
    </div>
  );
}

const requests = [
  { name: 'PDF export', teams: 28, days: 4, quote: 'I need a PDF for our board meeting.' },
  { name: 'Autosave drafts', teams: 19, days: 3, quote: 'I lost my draft when I closed the tab.' },
  { name: 'Bulk invites', teams: 15, days: 2, quote: 'Let me invite the whole team at once.' },
];
const months = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const posters = [
  {
    name: 'Sunset',
    image: './jazz-day.webp',
    description: 'Harbour Jazz above a saxophone, with 16 Aug in small print at the bottom.',
    feedback: 'I can read the name, but the date gets lost.',
  },
  {
    name: 'Night sky',
    image: './jazz-night.webp',
    description: 'Harbour Jazz with 16 Aug in large yellow letters above a saxophone.',
    feedback: 'I’d print this one. The name and date both stand out.',
  },
];
const quotes = [
  { name: 'Quay Press', price: 90, delivery: 'Saturday' },
  { name: 'Metro Print', price: 120, delivery: 'Thursday' },
];

function Examples() {
  const [view, select] = useState(0);
  const [included, plan] = useState([true, false, false]);
  const selected = requests.filter((_, i) => included[i]);
  const days = selected.reduce((sum, item) => sum + item.days, 0);
  const teams = selected.reduce((sum, item) => sum + item.teams, 0);

  // The hire starts on the first of the selected month. Each point is a month boundary.
  const [start, hire] = useState(5);
  const pay = (12 - start) * 4000;
  const cash = 96000 - 12 * 4000 - pay;
  const reserve = 24000;
  const x = (month: number) => 56 + 25 * month;
  const y = (balance: number) => 130 - balance / 800;

  const [poster, choosePoster] = useState(posters[0]);
  const [printer, choosePrinter] = useState<(typeof quotes)[number] | null>(null);
  const [recorded, record] = useState(false);
  const [sofa, resizeSofa] = useState(240);
  const gap = 300 - sofa;
  const spare = gap - 80;

  const [coast, chooseCoast] = useState(false);
  const [hike, chooseHike] = useState(true);
  const trip = coast
    ? { place: 'Brighton', fare: 32, lunch: 18, idea: 'Walk the seafront, then get fish and chips by the pier.' }
    : hike
      ? {
          place: 'Box Hill',
          fare: 16,
          lunch: 12,
          idea: 'Take the train to Box Hill & Westhumble. Pack a picnic for the viewpoint.',
        }
      : {
          place: 'Oxford',
          fare: 36,
          lunch: 16,
          idea: 'Explore the free galleries at the Ashmolean and eat at the Covered Market.',
        };

  const examples = [
    {
      name: 'Product planning',
      folder: 'Work',
      summary: days ? `${teams} teams in ${days} days` : '5 days free',
      Icon: IconArrange,
      question: 'What should we ship in five days?',
      instruction: 'Each team named one priority. How many teams can you help this week?',
      source: '62 requests',
      note: requests.map(({ name, teams, quote }) => (
        <p key={name}>
          <strong>{teams} teams</strong>
          <br />“{quote}”
        </p>
      )),
      controls: (
        <div class="canvas-node">
          <CardTitle type="status" title="Next release" />
          <div class="paper release-plan">
            {requests.map(({ name, days }, i) => (
              <label key={name}>
                <input
                  type="checkbox"
                  checked={included[i]}
                  onChange={() => plan(included.map((on, j) => (i === j ? !on : on)))}
                />
                {name} <span>{days} days</span>
              </label>
            ))}
            <div class={days > 5 ? 'over' : ''}>
              {days} of 5 days{days > 5 && ' ⚠ Over capacity'}
              <div class="capacity" aria-hidden="true">
                {[1, 2, 3, 4, 5].map((day) => (
                  <span key={day} class={day <= days ? 'used' : ''} />
                ))}
              </div>
            </div>
          </div>
        </div>
      ),
      answer: (
        <>
          <strong>
            {days > 5 ? `You’d need ${days} days.` : days ? `This helps ${teams} teams.` : 'Five days to fill.'}
          </strong>
          <p>
            {days > 5
              ? `That would help ${teams} teams, but it won’t fit this week. Save PDF export for the next release.`
              : days === 5
                ? 'Autosave and bulk invites fit exactly. Together they help six more teams than PDF export alone.'
                : included[0]
                  ? 'PDF export is the most popular request. That leaves one day, too little for either of the others.'
                  : days
                    ? `That leaves ${5 - days} days. You can still fit ${included[1] ? 'bulk invites' : 'autosave'}.`
                    : 'Start with the most popular request or see how many teams the two smaller ones would help.'}
          </p>
          <button
            type="button"
            class="compare-plan"
            onClick={() => plan(days === 5 ? [true, false, false] : [false, true, true])}
          >
            {days === 5 ? 'Compare PDF export' : 'Try autosave and invites'} →
          </button>
        </>
      ),
    },
    {
      name: 'Finance',
      folder: 'Work',
      summary: `${months[start]} · ${pounds(cash)} left`,
      Icon: IconNodeGraph,
      question: 'When can we afford to hire?',
      instruction: 'Move the start date on the forecast to keep at least £24,000 in the bank.',
      source: 'Cash budget',
      note: (
        <>
          <strong>£96,000 on 1 January</strong>
          <p>We spend £4,000 more than we bring in each month. A new hire adds £4,000 a month.</p>
          <p>
            Keep at least <strong>£24,000</strong> in the bank.
          </p>
        </>
      ),
      controls: (
        <div class="canvas-node calculator">
          <CardTitle type="graph" title="Cash forecast" />
          <div class="paper">
            <div class="legend">
              <span>
                Year end <strong>{pounds(cash)}</strong>
              </span>
              <span>
                Reserve <strong>{pounds(reserve)}</strong>
              </span>
            </div>
            <svg
              viewBox="0 0 370 156"
              role="img"
              aria-label={`Hiring in ${months[start]} leaves ${pounds(cash)} at year end. The reserve is £24,000.`}
            >
              {[96000, 48000, reserve, 0].map((amount) => (
                <g key={amount}>
                  <path d={`M56 ${y(amount)}h300`} stroke="var(--c-line)" />
                  <text x="0" y={y(amount) + 5}>
                    {amount ? `£${amount / 1000}k` : '£0'}
                  </text>
                </g>
              ))}
              {['Jan', 'Apr', 'Jul', 'Oct', 'End'].map((label, i) => (
                <text key={label} x={x(3 * i)} y="152" text-anchor="middle">
                  {label}
                </text>
              ))}
              <path d={`M${x(start)} 8V132`} stroke="var(--c-text)" stroke-dasharray="3 3" />
              <path d={`M56 ${y(reserve)}h300`} stroke="var(--c-rel-informs)" stroke-width="3" stroke-dasharray="7 4" />
              <path
                d={`M56 10 L${x(start)} ${y(96000 - start * 4000)} L356 ${y(cash)}`}
                stroke="var(--c-rel-supports)"
                stroke-width="3"
                fill="none"
              />
              <circle
                cx={x(start)}
                cy={y(96000 - start * 4000)}
                r="5"
                fill="var(--c-rel-supports)"
                stroke="white"
                stroke-width="2"
              />
              <circle cx="356" cy={y(cash)} r="5" fill="var(--c-rel-supports)" />
            </svg>
            <label>
              Start month <strong>{months[start]}</strong>
              <input
                aria-label="Start month"
                aria-valuetext={months[start]}
                type="range"
                min="1"
                max="12"
                value={start + 1}
                onInput={(e) => hire(e.currentTarget.valueAsNumber - 1)}
              />
            </label>
          </div>
        </div>
      ),
      answer: (
        <>
          <strong>
            {cash === reserve
              ? 'July fits exactly.'
              : `${pounds(Math.abs(cash - reserve))} ${cash < reserve ? 'below' : 'above'} reserve.`}
          </strong>
          <p>
            Hiring in {months[start]} costs <strong>{pounds(pay)}</strong> this year, leaving {pounds(cash)} at the end
            of December.
          </p>
          <p>
            {cash < reserve
              ? 'July is the first month that works.'
              : 'Each month you wait keeps another £4,000 in the bank.'}
          </p>
        </>
      ),
    },
    {
      name: 'Design',
      folder: 'Work',
      summary: `${poster.name} poster`,
      Icon: IconPen,
      question: 'Which poster would you print?',
      instruction: 'Pick a poster to see how it looks across the station platform.',
      source: 'Client brief',
      note: (
        <>
          <strong>Harbour Jazz</strong>
          <p>16 August at 7 pm on Pier 4</p>
          <p>“People will see this from a passing train. Can they catch the name and the date?”</p>
        </>
      ),
      controls: (
        <div class="canvas-node">
          <CardTitle type="image" title="Concert posters" />
          <div class="paper posters" role="group" aria-label="Choose a poster">
            {posters.map((option) => (
              <button
                type="button"
                key={option.name}
                aria-pressed={poster === option}
                onClick={() => choosePoster(option)}
              >
                <img width="480" height="600" src={option.image} alt={option.description} />
                {poster === option && <span aria-hidden="true">✓ </span>}
                {option.name}
              </button>
            ))}
          </div>
        </div>
      ),
      answer: (
        <>
          <div class="platform">
            <img src={poster.image} alt={`${poster.name} poster on the station wall`} />
          </div>
          <p>{poster.feedback}</p>
        </>
      ),
    },
    {
      name: 'Agent work',
      folder: 'Work',
      summary: recorded && printer ? printer.name : '1 decision',
      Icon: IconNodeStatus,
      question: 'What do your agents need from you?',
      instruction: 'Would you pay £30 more to get the Harbour Jazz posters two days sooner?',
      board: (
        <div class="chain agent-work">
          <div class="canvas-node">
            <CardTitle type="json-render" title="Work Board" />
            <iframe title="Harbour Jazz agent tasks" src="./workboard.html" sandbox="allow-scripts" />
          </div>
          <div class="canvas-node">
            <CardTitle type="json-render" title="Overview" />
            <div class="workboard-view">
              <div class="workboard-return">
                <div class="workboard-grid">
                  <div class="workboard-stack">
                    <section>
                      <h3>What came back</h3>
                      <small class="workboard-agent">✧ Buyer · Print quotes</small>
                      {quotes.map((quote) => (
                        <p key={quote.name}>
                          <strong>{quote.name}</strong>
                          <span>
                            £{quote.price} · {quote.delivery}
                          </span>
                        </p>
                      ))}
                    </section>
                    <section>
                      <h3>Planned work</h3>
                      <div class="print-plan">
                        <img src={poster.image} width="44" height="55" alt={`${poster.name} poster for print`} />
                        <div>
                          Prepare “{poster.name}” for print
                          <small>Plan saved. Not sent.</small>
                        </div>
                      </div>
                    </section>
                  </div>
                  <section class="printer-choice">
                    <h3 class={recorded ? '' : 'workboard-attention'}>
                      {recorded ? '✓ Answer recorded' : '◇ Needs your decision'}
                    </h3>
                    <div role="status">
                      {recorded && printer ? (
                        <p>
                          You chose {printer.name} for delivery on {printer.delivery}. No order was placed.
                        </p>
                      ) : (
                        <fieldset>
                          <legend>Who should print the posters?</legend>
                          {quotes.map((quote) => (
                            <label key={quote.name}>
                              <input
                                type="radio"
                                name="printer"
                                checked={printer === quote}
                                onChange={() => choosePrinter(quote)}
                              />
                              {quote.name}
                            </label>
                          ))}
                        </fieldset>
                      )}
                    </div>
                    <small>
                      {recorded
                        ? 'On your own board, your agents can read the answer.'
                        : 'Save the answer for your agents. This demo won’t place an order.'}
                    </small>
                    <button
                      type="button"
                      disabled={!printer}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && e.repeat) e.preventDefault();
                      }}
                      onClick={(e) => {
                        if (e.detail > 1) return;
                        if (recorded) choosePrinter(null);
                        record(!recorded);
                      }}
                    >
                      {recorded ? 'Try again' : 'Record answer'}
                    </button>
                  </section>
                </div>
              </div>
            </div>
          </div>
        </div>
      ),
    },
    {
      name: 'Day trip',
      folder: 'Personal',
      summary: `${trip.place} · £${trip.fare + trip.lunch}`,
      Icon: IconNodeImage,
      question: 'Where should we go on Saturday?',
      instruction: 'Follow the branches to find a trip that works for everyone.',
      source: 'Group chat',
      note: (
        <>
          <p>
            <strong>Jo</strong> “Saturday only. We need to be back in London that night.”
          </p>
          <p>
            <strong>Sam</strong> “Can we go by train?”
          </p>
          <p>
            <strong>Alex</strong> “£60 each, including lunch. Deal?”
          </p>
        </>
      ),
      controls: (
        <div class="tree">
          <Choice label="Fancy the sea?" yes={coast} choose={chooseCoast} result="Brighton" />
          <Choice label="Up for a hike?" yes={coast ? null : hike} choose={chooseHike} result="Box Hill" />
          <span class={`outcome ${!coast && !hike ? 'route' : ''}`}>Oxford</span>
        </div>
      ),
      answer: (
        <>
          <strong>
            {trip.place} · £{trip.fare + trip.lunch} each
          </strong>
          <p>{trip.idea}</p>
          <p>
            Allow £{trip.fare} for a return train and £{trip.lunch} for lunch. That leaves £
            {60 - trip.fare - trip.lunch} each.
          </p>
        </>
      ),
    },
    {
      name: 'Living room',
      folder: 'Personal',
      summary: `${sofa} cm sofa`,
      Icon: IconMinimap,
      question: 'How wide can our new sofa be?',
      instruction: 'Resize the sofa to leave a clear path to the balcony.',
      source: 'Room notes',
      note: (
        <>
          <strong>3 metres wall to wall</strong>
          <p>The sofa goes against the left wall. The balcony door is on the right.</p>
          <p>
            Leave at least <strong>80 cm</strong> to walk past the sofa.
          </p>
        </>
      ),
      controls: (
        <div class="canvas-node calculator">
          <CardTitle type="html" title="Floor plan" />
          <div class="paper">
            <svg
              class="room"
              viewBox="0 -20 300 170"
              role="img"
              aria-label={`A ${sofa} cm sofa leaves ${gap} cm for the path to the balcony.`}
            >
              <image href="./room.webp" width="300" height="150" />
              <rect x="220" width="80" height="150" fill="white" opacity=".5" />
              <path d="M220 84V150" stroke="var(--c-muted)" stroke-dasharray="4 3" />
              <path d="M0 1H220" stroke="var(--c-text)" stroke-width="4" />
              <text x="260" y="-5" text-anchor="middle">
                Balcony ↑
              </text>
              <image class="sofa" href="./sofa.webp" y="4" width={sofa} height="80" preserveAspectRatio="none" />
              <path
                d={`M${sofa + 2} 51H298m-5 -4 5 4 -5 4M${sofa + 7} 47l-5 4 5 4`}
                fill="none"
                stroke="var(--c-text)"
                stroke-width="1.5"
              />
              <text x={sofa + gap / 2} y="43" fill="var(--c-text)" font-weight="600" text-anchor="middle">
                {gap} cm
              </text>
            </svg>
            <label>
              Sofa width <strong>{sofa} cm</strong>
              <input
                type="range"
                aria-label="Sofa width"
                aria-valuetext={`${sofa} cm`}
                min="180"
                max="250"
                step="10"
                value={sofa}
                onInput={(e) => resizeSofa(e.currentTarget.valueAsNumber)}
              />
            </label>
          </div>
        </div>
      ),
      answer: (
        <>
          <strong>
            {spare < 0 ? `${-spare} cm too wide.` : spare === 0 ? 'An exact fit.' : `${spare} cm to spare.`}
          </strong>
          <p>
            A {sofa} cm sofa leaves {gap} cm to walk past. The widest sofa that keeps the doorway clear is 220 cm.
          </p>
          <button type="button" class="compare-plan" onClick={() => resizeSofa(spare === 0 ? 240 : 220)}>
            {spare === 0 ? 'Compare 240 cm' : 'Try 220 cm'} →
          </button>
        </>
      ),
    },
  ];
  const example = examples[view];
  return (
    <>
      <div class="example-library" role="group" aria-label="Try an example">
        {['Work', 'Personal'].map((folder) => (
          <div key={folder} role="group" aria-label={folder}>
            <span class="folder-label">
              <svg
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.3"
                aria-hidden="true"
              >
                <path d="M1.5 12V4Q1.5 2.5 3 2.5H6L8 4.5H13Q14.5 4.5 14.5 6V12Q14.5 13.5 13 13.5H3Q1.5 13.5 1.5 12Z" />
              </svg>
              {folder}
            </span>
            {examples.map(
              ({ name, Icon, summary, folder: parent }, i) =>
                parent === folder && (
                  <button
                    class="home-card"
                    type="button"
                    key={name}
                    aria-label={name}
                    aria-describedby={`summary-${i}`}
                    aria-pressed={view === i}
                    onClick={() => select(i)}
                  >
                    <Icon size={18} />
                    <strong>{name}</strong>
                    <span id={`summary-${i}`}>{summary}</span>
                  </button>
                ),
            )}
          </div>
        ))}
      </div>
      <div class="example">
        <h3>{example.question}</h3>
        <p>{example.instruction}</p>
        {example.board ?? (
          <div class="chain">
            <div class="canvas-node context-pinned">
              <div class="node-content">
                <CardTitle type="markdown" title={example.source}>
                  <span class="pinned">
                    <IconPin size={15} /> Pinned
                  </span>
                </CardTitle>
                <div class="paper">{example.note}</div>
              </div>
            </div>
            {example.controls}
            <div class="canvas-node answer">
              <div class="node-content">
                <CardTitle type="response" title="AI assistant" />
                <div class="paper" aria-live="polite" aria-atomic="true" key={example.name}>
                  {example.answer}
                </div>
                <div class="receipt">
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.8"
                    aria-hidden="true"
                  >
                    <path d={GLYPHS.eye} />
                  </svg>
                  Read: {example.source}
                </div>
              </div>
            </div>
          </div>
        )}
        <a href="#start">Make your first board →</a>
      </div>
    </>
  );
}

startDemo();
render(<CanvasDemo />, document.getElementById('app')!);
render(<Examples />, document.getElementById('try')!);

const line = document.querySelector('.copy-line')!;
const text = line.firstElementChild!;
const button = document.createElement('button');
button.type = 'button';
button.textContent = 'Copy';
button.setAttribute('aria-live', 'polite');
button.onclick = async () => {
  try {
    await navigator.clipboard.writeText(text.textContent!);
    button.textContent = 'Copied';
  } catch {
    window.getSelection()?.selectAllChildren(text);
    button.textContent = 'Copy manually';
  }
  setTimeout(() => {
    button.textContent = 'Copy';
  }, 2500);
};
line.append(button);
