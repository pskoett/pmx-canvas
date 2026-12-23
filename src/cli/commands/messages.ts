// Agent message commands: messages start|peers|send|claim|mark|renew|end.

import {
  cmd,
  die,
  getStringFlag,
  invokeOperation,
  optionalNumberFlag,
  output,
  parseFlags,
  requireFlag,
  showCommandHelp,
} from '../shared.js';

/** Each CLI call is its own process, so the lease must outlive the gaps between them. */
const CLI_SESSION_TTL_SECONDS = 3600;

cmd(
  'messages',
  'Exchange messages with other agent sessions on one board',
  [
    'export PMX_CANVAS_MESSAGE_SESSION=$(pmx-canvas messages start --label api-agent | jq -r .session)',
    'pmx-canvas messages peers',
    'pmx-canvas messages send --target <peer-id> --message "Does it survive a hard reload?" --request-id $(uuidgen)',
    'pmx-canvas messages claim',
    'pmx-canvas messages mark <message-id>',
    'pmx-canvas messages end',
  ],
  async (args) => {
    const { positional, flags } = parseFlags(args);
    const action = positional[0];
    if (flags.help || flags.h || !action) return showCommandHelp('messages');
    // A session belongs to one board: the routed --board, else the board open when it started.
    const routing = typeof flags.board === 'string' ? { targetBoardId: flags.board } : {};

    if (action === 'start') {
      output(
        await invokeOperation('messages.session.start', {
          ...routing,
          label: getStringFlag(flags, 'label'),
          starterLabel: getStringFlag(flags, 'starter'),
          ttlSeconds: optionalNumberFlag(flags, 'ttl', 'Use whole seconds, 15 to 86400.') ?? CLI_SESSION_TTL_SECONDS,
        }),
      );
      return;
    }

    const session = getStringFlag(flags, 'session') ?? process.env.PMX_CANVAS_MESSAGE_SESSION;
    if (!session)
      die(
        'Missing message session.',
        'Run `pmx-canvas messages start` and pass --session or set PMX_CANVAS_MESSAGE_SESSION.',
      );
    const options = { session };

    if (action === 'renew' || action === 'end') {
      output(await invokeOperation(`messages.session.${action}`, {}, options));
      return;
    }
    if (action === 'peers' || action === 'claim') {
      output(await invokeOperation('messages.run', { ...routing, action }, options));
      return;
    }
    if (action === 'mark') {
      const id = positional[1] ?? requireFlag(flags, 'id', 'Pass the message id to acknowledge.');
      output(await invokeOperation('messages.run', { ...routing, action, id }, options));
      return;
    }
    if (action === 'send') {
      output(
        await invokeOperation(
          'messages.run',
          {
            ...routing,
            action,
            target: requireFlag(flags, 'target', 'Pass a peer id from `pmx-canvas messages peers`.'),
            message: requireFlag(flags, 'message', 'Pass the text to send.'),
            // Caller-chosen, so a retry after a lost response can reuse it.
            requestId: requireFlag(
              flags,
              'request-id',
              'Pass a new UUID (uuidgen) per message and reuse it only to retry that message.',
            ),
            cardId: getStringFlag(flags, 'card'),
            replyTo: getStringFlag(flags, 'reply-to'),
          },
          options,
        ),
      );
      return;
    }
    die(`Unknown messages action: ${action}`, 'Use start, peers, send, claim, mark, renew or end.');
  },
);
