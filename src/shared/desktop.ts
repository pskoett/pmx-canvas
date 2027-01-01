// Page capabilities control presentation only. The host verifies the sender, view,
// origin and user gesture independently. Canvas never receives the Roam channel.
export type Catalog<W extends string> = {
  boards: { id: string; name: string; role: 'edit' | 'comment' | 'read' }[];
  key: string;
  project: W | '';
  folder: string;
};

export type ChatTarget<W extends string> = {
  key: string;
  origin: string;
  board: string;
  workspace: W | '';
  project: W | '';
  link: string;
};

export type BoardRequest = { board: string; id: string; message: string; job?: string; audience?: string };
export type ChatRequest<W extends string> = BoardRequest & {
  workspace: W;
  link: string;
  signal: AbortSignal;
  finish(error: string): void;
};

type DesktopEvents<W extends string> = {
  'pmx-choose': string | undefined;
  'pmx-unavailable': string;
  'pmx-chat': ChatTarget<W> | null;
  'pmx-palette': Record<string, string>;
  'pmx-send': ChatRequest<W>;
};

export type WorkspaceRequest<W extends string> =
  | { action: 'settingsLinks'; settings: string; radius: string; profile: string; profileOwner: string }
  | { action: 'piSettings' | 'closeChat' | 'list' | 'chats' }
  | { action: 'saveChat'; key: string; workspace: W; previous: string }
  | { action: 'local'; href: string; workspace: W; board?: string; link?: string }
  | { action: 'roster'; workspaces: string }
  | { action: 'binding'; workspace: W; href: string; board: string; link: string; state: 'pending' | 'ready' }
  | { action: 'authorize'; origin: string; project: W; href: string }
  | { action: 'open'; origin: string; board: string; key: string }
  | { action: 'open' | 'boards' | 'disconnect' | 'connect'; origin: string };

type Replies<W extends string> = { list: string[]; chats: W[]; boards: Catalog<W>; connect: string };
export type WorkspaceBridge<W extends string> = {
  postMessage<R extends WorkspaceRequest<W>>(
    request: R,
  ): Promise<R['action'] extends keyof Replies<W> ? Replies<W>[R['action']] : true>;
};

export type Channels<W extends string> = {
  pmxWorkspace?: WorkspaceBridge<W>;
  pmxLocalName?: { postMessage(name: string | null): Promise<string> };
};

export function desktop<W extends string = string>() {
  const host = globalThis.window as Window & { pmxDesktop?: Channels<W>; webkit?: { messageHandlers?: Channels<W> } };
  const channels = host?.pmxDesktop ?? host?.webkit?.messageHandlers;
  return {
    embedded: !!host?.pmxDesktop || !!globalThis.navigator?.userAgent.includes('PMXDesktop/'),
    workspace: channels?.pmxWorkspace,
    localName: channels?.pmxLocalName,
    chatBoard: globalThis.document?.documentElement?.dataset.pmxChatBoard,
    audience: globalThis.document?.documentElement?.dataset.pmxAudience,
    on<K extends keyof DesktopEvents<W>>(name: K, receive: (detail: DesktopEvents<W>[K]) => void) {
      const listener = (event: Event) => receive((event as CustomEvent<DesktopEvents<W>[K]>).detail);
      window.addEventListener(name, listener);
      return () => window.removeEventListener(name, listener);
    },
  };
}

export function requestBoardChat(item: BoardRequest): Promise<string> {
  return new Promise((resolve) => {
    const reply = `pmx-agent-reply-${item.id}`;
    const finish = (event?: Event) => {
      clearTimeout(timer);
      window.removeEventListener(reply, finish);
      const error: unknown = (event as CustomEvent | undefined)?.detail;
      resolve(typeof error === 'string' ? error : 'Check Chat before retrying.');
    };
    const timer = setTimeout(finish, 20000);
    window.addEventListener(reply, finish);
    window.dispatchEvent(new CustomEvent('pmx-agent-request', { detail: JSON.stringify(item) }));
  });
}

// Run in the host, outside the page. Sessions and saved choices belong to one
// local daemon profile. A preference names the immutable link, not just its session.
type Binding = { workspace: string; board: string; link: string };
export function selectLocal(
  board: string,
  visits: string[],
  sessions: Binding[],
  pendingBoards: string[],
  choice?: string[],
) {
  if (!board || visits.length > 1 || (visits.length && visits[0] !== board)) return { state: 'none' };
  const matches = sessions.filter((s) => s.board === board && s.link && s.workspace);
  if (!matches.length) return { state: 'none' };
  // An unknown binding may still turn the only match into two. A stale
  // explicit choice must never fall back to a different audience.
  const eligible = choice
    ? matches.filter((s) => choice.length === 2 && s.workspace === choice[0] && s.link === choice[1])
    : pendingBoards.some((pending) => !pending || pending === board)
      ? []
      : matches;
  return eligible.length === 1 ? { state: 'selected', ...eligible[0] } : { state: 'choose' };
}

// Keep the persisted Mac keys. A store belongs to one HTTPS origin, and a
// project belongs to one store/account pair. The host supplies UTF-8 base64.
export function selectHosted(store: string, account64: string, board64: string, chats: Record<string, string>) {
  if (!store || !account64) return null;
  const projectKey = `${store}:${account64}`;
  const project = chats[projectKey] ?? '';
  const key = project && board64 ? `${project}:${board64}` : '';
  return { projectKey, project, key, workspace: chats[key] ?? '' };
}
