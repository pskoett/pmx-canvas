export type Catalog<W extends string> = {
    boards: {
        id: string;
        name: string;
        role: 'edit' | 'comment' | 'read';
    }[];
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
export type BoardRequest = {
    board: string;
    id: string;
    message: string;
    job?: string;
    audience?: string;
};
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
export type WorkspaceRequest<W extends string> = {
    action: 'settingsLinks';
    settings: string;
    radius: string;
    profile: string;
    profileOwner: string;
} | {
    action: 'piSettings' | 'closeChat' | 'list' | 'chats';
} | {
    action: 'saveChat';
    key: string;
    workspace: W;
    previous: string;
} | {
    action: 'newLocalChat';
    request: string;
    key: string;
    board: string;
    previous: W;
    workspace?: W;
    link?: string;
    cancel?: '1';
} | {
    action: 'local';
    href: string;
    workspace: W;
    board?: string;
    link?: string;
} | {
    action: 'roster';
    workspaces: string;
} | {
    action: 'binding';
    workspace: W;
    href: string;
    board: string;
    link: string;
    state: 'pending' | 'ready';
    share: 'owner' | '';
} | {
    action: 'authorize';
    origin: string;
    project: W;
    href: string;
} | {
    action: 'open';
    origin: string;
    board: string;
    key: string;
} | {
    action: 'open' | 'boards' | 'disconnect' | 'connect';
    origin: string;
};
type Replies<W extends string> = {
    list: string[];
    chats: W[];
    boards: Catalog<W>;
    connect: string;
};
export type WorkspaceBridge<W extends string> = {
    postMessage<R extends WorkspaceRequest<W>>(request: R): Promise<R['action'] extends keyof Replies<W> ? Replies<W>[R['action']] : true>;
};
export type Channels<W extends string> = {
    pmxWorkspace?: WorkspaceBridge<W>;
    pmxLocalName?: {
        postMessage(name: string | null): Promise<string>;
    };
};
export declare function desktop<W extends string = string>(): {
    embedded: boolean;
    workspace: WorkspaceBridge<W> | undefined;
    boardShare: Binding | undefined;
    localName: {
        postMessage(name: string | null): Promise<string>;
    } | undefined;
    chatBoard: string | undefined;
    audience: string | undefined;
    on<K extends keyof DesktopEvents<W>>(name: K, receive: (detail: DesktopEvents<W>[K]) => void): () => void;
};
export declare function requestBoardChat(item: BoardRequest): Promise<string>;
type Binding = {
    workspace: string;
    board: string;
    link: string;
};
export declare function selectLocal(board: string, visits: string[], sessions: Binding[], pendingBoards: string[], choice?: string[]): {
    state: string;
} | {
    workspace: string;
    board: string;
    link: string;
    state: string;
};
export declare function selectHosted(store: string, account64: string, board64: string, chats: Record<string, string>): {
    projectKey: string;
    project: string;
    key: string;
    workspace: string;
} | null;
export {};
