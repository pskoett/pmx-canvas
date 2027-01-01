import type { BoardCursor } from '../../shared/agent-presence';
import type { SteerableAgent } from './presence-store';
/**
 * On a Box the composer may steer only its sender's own agents, so its roster is theirs, not
 * presence. With personal connections the server picks the session, and there is no `target`.
 */
export declare const myBoxAgents: import("@preact/signals-core").Signal<(Omit<SteerableAgent, "target"> & {
    target?: string;
    /** Personal connections only: who runs it, its sessions here, and where each instruction stands. */
    owner?: string;
    idle?: boolean;
    sessions?: string[];
    latest?: Array<{
        id: string;
        state: "waiting" | "claimed" | "received" | "cancelled";
    }>;
    followUp?: string;
})[]>;
export declare const boardCursors: import("@preact/signals-core").Signal<BoardCursor[]>;
export declare const boardFocus: import("@preact/signals-core").ReadonlySignal<Map<string, string>>;
export declare function watchBoardCursors(board: string): () => void;
export declare function watchMyBoxAgents(): () => void;
