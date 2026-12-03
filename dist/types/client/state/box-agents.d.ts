import type { BoardCursor } from '../../shared/agent-presence';
/** A Box composer target: an agent this person started that has connected. */
export interface BoxAgent {
    value: string;
    label: string;
    attached: boolean;
    steerable: boolean;
    pendingSteers: number;
    polling: boolean;
}
/** On a Box the composer may steer only its sender's own agents, so its roster is theirs, not presence. */
export declare const myBoxAgents: import("@preact/signals-core").Signal<BoxAgent[]>;
export declare const boardCursors: import("@preact/signals-core").Signal<BoardCursor[]>;
export declare const boardFocus: import("@preact/signals-core").ReadonlySignal<Map<string, string>>;
export declare function watchBoardCursors(board: string): () => void;
export declare function watchMyBoxAgents(): () => void;
