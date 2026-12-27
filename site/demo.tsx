import { type ComponentChildren, render } from 'preact';
import { useState } from 'preact/hooks';
import { GLYPHS } from '../src/client/canvas/NodeContextMark.js';
import { getNodeIcon, IconArrange, IconNodeGraph, IconNodeImage, IconPen, IconPin } from '../src/client/icons.js';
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

  const variants = ['Original', 'Audience', 'Email choice'];
  const [variant, design] = useState(0);
  const [notify, setNotify] = useState(true);
  const [shared, share] = useState(false);
  const email = variant !== 2 || notify;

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
      summary: days ? `${teams} teams in ${days} days` : 'No requests selected',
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
      summary: variant === 2 && !email ? 'Access without email' : `${variants[variant]} prototype`,
      Icon: IconPen,
      question: 'Why do people hesitate to share?',
      instruction: 'Try three versions of the Share button. No one gets an email.',
      source: 'Interviews',
      note: (
        <>
          <strong>5 of 8 stopped at Share.</strong>
          <p>“Can the client see this too? It’s still a draft.”</p>
          <p>“I want the team to have access, but I don’t want to email everyone again.”</p>
        </>
      ),
      controls: (
        <div class="canvas-node">
          <CardTitle type="html" title="Sharing prototype" />
          <div class="paper prototype">
            <div role="group" aria-label="Design variants">
              {variants.map((label, i) => (
                <button
                  type="button"
                  key={label}
                  aria-pressed={i === variant}
                  onClick={() => {
                    design(i);
                    share(false);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <strong>{shared ? 'Report shared' : 'Share April report'}</strong>
            <p>
              {shared
                ? `Four teammates have access. ${email ? 'All four got an email.' : 'No email sent.'}`
                : variant === 0
                  ? 'Share this report with the project?'
                  : 'Only the four people on your team can open this report.'}
            </p>
            {!shared && variant === 2 && (
              <label>
                <input type="checkbox" checked={notify} onChange={() => setNotify(!notify)} /> Send an email
              </label>
            )}
            <button class="start" type="button" onClick={() => share(!shared)}>
              {shared ? 'Try again' : variant === 0 ? 'Share' : email ? 'Share and email 4 people' : 'Give access only'}
            </button>
          </div>
        </div>
      ),
      answer: (
        <>
          <strong>
            {
              [
                'Who is “the project”?',
                'The audience is clear.',
                email ? 'Let people opt out.' : 'Access without email.',
              ][variant]
            }
          </strong>
          <p>
            {
              [
                'People have to click Share to find out who gets the report. Try naming the audience before they commit.',
                'This answers the client question. But the second person still has to send an email to grant access.',
                'Try this in the next interview: “Give your team access without sending an email.” See if they can do it without help.',
              ][variant]
            }
          </p>
        </>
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
