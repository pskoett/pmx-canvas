// Query/analysis commands: search, validate, validate spec, code-graph,
// spatial, and watch.

import {
  buildGraphRequestBody,
  buildHtmlPrimitiveRequestBody,
  buildJsonRenderRequestBody,
  cmd,
  die,
  getBaseUrl,
  getStringFlag,
  invokeOperation,
  isRecord,
  optionalNumberFlag,
  output,
  parseFlags,
  showCommandHelp,
} from '../shared.js';
import {
  ALL_SEMANTIC_WATCH_EVENT_TYPES,
  formatCompactWatchEvent,
  parseSemanticEventFilter,
  parseSseStream,
  SemanticWatchReducer,
} from '../watch.js';

// ── search ───────────────────────────────────────────────────
cmd(
  'search',
  'Search nodes by title or content',
  ['pmx-canvas search "design doc"', 'pmx-canvas search --query "TODO" --folder "Research" --board-id <id>'],
  async (args) => {
    const { positional, flags } = parseFlags(args);
    if (flags.help || flags.h) return showCommandHelp('search');

    const query = positional[0] || (typeof flags.query === 'string' ? flags.query : '');
    if (!query) die('Missing search query', 'pmx-canvas search "query"');

    if (flags.scope !== undefined && flags.scope !== 'active' && flags.scope !== 'library')
      die('--scope must be active or library.');
    const result = await invokeOperation('search', {
      q: query,
      ...(flags.scope ? { scope: flags.scope } : flags.library ? { scope: 'library' } : {}),
      ...(typeof flags['board-id'] === 'string' ? { boardId: flags['board-id'] } : {}),
      ...(typeof flags.folder === 'string' ? { folder: flags.folder } : {}),
      ...(typeof flags.limit === 'string' ? { limit: Number(flags.limit) } : {}),
    });
    output(result);
  },
);

cmd(
  'memory-graph',
  'Explore the board/card relation graph (summary-only)',
  [
    'pmx-canvas memory-graph',
    'pmx-canvas memory-graph --focus pins --depth 2',
    'pmx-canvas memory-graph --projection boards',
  ],
  async (args) => {
    const { flags } = parseFlags(args);
    if (flags.help || flags.h) return showCommandHelp('memory-graph');
    if (flags.depth !== undefined && (typeof flags.depth !== 'string' || !flags.depth.trim())) {
      die('--depth requires an integer from 0 to 4.');
    }
    output(
      await invokeOperation('memory-graph.get', {
        ...(typeof flags.focus === 'string' ? { focus: flags.focus } : {}),
        ...(flags.depth !== undefined ? { depth: Number(flags.depth) } : {}),
        ...(flags.projection !== undefined ? { projection: flags.projection } : {}),
      }),
    );
  },
);

cmd(
  'context',
  'Read the budgeted cross-board context brief; on Home returns only {boardContext} with status no-board-open',
  ['pmx-canvas context --consumer codex --budget 16000'],
  async (args) => {
    const { flags } = parseFlags(args);
    if (flags.help || flags.h) return showCommandHelp('context');
    output(
      await invokeOperation('context.get', {
        ...(typeof flags.consumer === 'string' ? { consumer: flags.consumer } : {}),
        ...(typeof flags.since === 'string' || typeof flags.since === 'number' ? { since: Number(flags.since) } : {}),
        ...(typeof flags.budget === 'string' || typeof flags.budget === 'number'
          ? { budget: Number(flags.budget) }
          : {}),
      }),
    );
  },
);

// ── validate ─────────────────────────────────────────────────
cmd(
  'validate',
  'Validate the current layout for collisions and missing edge endpoints',
  ['pmx-canvas validate'],
  async (args) => {
    const { flags } = parseFlags(args);
    if (flags.help || flags.h) return showCommandHelp('validate');

    const result = await invokeOperation('validate.get', {});
    output(result);
  },
);

cmd(
  'validate spec',
  'Validate a json-render spec or graph payload without creating a node',
  [
    'pmx-canvas validate spec --type json-render --spec-file ./dashboard.json',
    'pmx-canvas validate spec --type graph --graph-type bar --data-file ./metrics.json --x-key label --y-key value',
    'pmx-canvas validate spec --type html-primitive --kind choice-grid --data-file ./options.json',
    'pmx-canvas validate spec --type json-render --spec-file ./dashboard.json --summary',
  ],
  async (args) => {
    const { flags } = parseFlags(args, { boolFlags: ['summary'] });
    if (flags.help || flags.h) return showCommandHelp('validate spec');

    const type = getStringFlag(flags, 'type');
    if (type !== 'json-render' && type !== 'graph' && type !== 'html-primitive') {
      die('validate spec requires --type json-render, --type graph, or --type html-primitive.');
    }

    let body: Record<string, unknown>;
    if (type === 'json-render') {
      body = {
        type,
        spec: (await buildJsonRenderRequestBody({ ...flags, title: String(flags.title ?? 'Validation') })).spec,
      };
    } else if (type === 'html-primitive') {
      const primitiveBody = await buildHtmlPrimitiveRequestBody(flags);
      body = {
        type,
        kind: primitiveBody.primitive,
        ...(typeof primitiveBody.title === 'string' ? { title: primitiveBody.title } : {}),
        ...(isRecord(primitiveBody.data) ? { data: primitiveBody.data } : {}),
      };
    } else {
      body = { type, ...(await buildGraphRequestBody(flags)) };
    }

    const result = (await invokeOperation('spec.validate', body)) as Record<string, unknown>;
    if (flags.summary) {
      output({
        ok: result.ok,
        type: result.type,
        summary: result.summary,
      });
      return;
    }
    output(result);
  },
);

// ── code-graph ───────────────────────────────────────────────
cmd('code-graph', 'Show auto-detected file dependency graph', ['pmx-canvas code-graph'], async (args) => {
  const { flags } = parseFlags(args);
  if (flags.help || flags.h) return showCommandHelp('code-graph');

  const result = await invokeOperation('code-graph.get', {});
  output(result);
});

// ── spatial ──────────────────────────────────────────────────
cmd(
  'spatial',
  'Spatial analysis: clusters, reading order, neighborhoods',
  ['pmx-canvas spatial', 'pmx-canvas spatial --board <id>'],
  async (args) => {
    const { flags } = parseFlags(args);
    if (flags.help || flags.h) return showCommandHelp('spatial');

    const result = await invokeOperation('spatial.get', {
      board: typeof flags.board === 'string' ? flags.board : undefined,
    });
    output(result);
  },
);

// ── watch ────────────────────────────────────────────────────
cmd(
  'watch',
  'Watch low-token semantic canvas changes over the existing SSE stream',
  [
    'pmx-canvas watch',
    'pmx-canvas watch --json',
    'pmx-canvas watch --events context-pin,move-end',
    'pmx-canvas watch --json --events connect --max-events 1',
  ],
  async (args) => {
    const { flags } = parseFlags(args);
    if (flags.help || flags.h) return showCommandHelp('watch');

    if (flags.json && flags.compact) {
      die('Use either --json or --compact, not both.');
    }

    const filtersRaw = typeof flags.events === 'string' ? flags.events : undefined;
    const requestedFilters = filtersRaw
      ? Array.from(
          new Set(
            filtersRaw
              .split(',')
              .map((value) => value.trim())
              .filter((value) => value.length > 0),
          ),
        )
      : [];
    const invalidFilter = requestedFilters.find(
      (value) => !ALL_SEMANTIC_WATCH_EVENT_TYPES.includes(value as (typeof ALL_SEMANTIC_WATCH_EVENT_TYPES)[number]),
    );
    if (invalidFilter) {
      die(
        `Invalid value in --events: ${invalidFilter}`,
        'Use a comma-separated subset of: context-pin,move-end,group,connect,remove',
      );
    }
    const filters = parseSemanticEventFilter(filtersRaw);
    if (filtersRaw && filters.size === 0) {
      die(
        `Invalid value for --events: ${filtersRaw}`,
        'Use a comma-separated subset of: context-pin,move-end,group,connect,remove',
      );
    }

    const maxEvents = optionalNumberFlag(flags, 'max-events', 'Use a positive integer, e.g. --max-events 1');
    const jsonMode = Boolean(flags.json);
    const reducer = new SemanticWatchReducer();

    const base = getBaseUrl();
    const controller = new AbortController();
    let response: Response;
    try {
      response = await fetch(`${base}/api/workbench/events`, {
        method: 'GET',
        headers: { Accept: 'text/event-stream' },
        signal: controller.signal,
      });
    } catch (error) {
      die(
        `Cannot connect to pmx-canvas event stream at ${base}: ${error instanceof Error ? error.message : String(error)}`,
        'Start the server first: pmx-canvas --no-open',
      );
    }

    if (!response.ok) {
      const text = await response.text();
      die(`Failed to open event stream: HTTP ${response.status}`, text);
    }
    if (!response.body) {
      die('Workbench event stream did not return a readable body.');
    }

    let emitted = 0;
    let receivedInitialPins = false;
    try {
      for await (const message of parseSseStream(response.body)) {
        const semanticEvents = reducer.handleMessage(message).filter((event) => filters.has(event.type));
        // The stream replays current pins before any live changes. Reduce the snapshot without announcing it.
        if (message.event === 'context-pins-changed' && !receivedInitialPins) {
          receivedInitialPins = true;
          continue;
        }

        for (const event of semanticEvents) {
          console.log(jsonMode ? JSON.stringify(event) : formatCompactWatchEvent(event));
          emitted++;
          if (maxEvents !== undefined && emitted >= maxEvents) {
            controller.abort();
            return;
          }
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      die(
        `Watch stream failed: ${error instanceof Error ? error.message : String(error)}`,
        'Ensure the server is still running and reachable.',
      );
    }
  },
);
