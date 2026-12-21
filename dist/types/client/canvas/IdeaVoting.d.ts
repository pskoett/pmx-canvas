export declare const votingOpen: import("@preact/signals-core").Signal<boolean>;
export declare const votingAvailable: import("@preact/signals-core").ReadonlySignal<boolean>;
export declare function IdeaActions({ id }: {
    id: string;
}): import("preact/src").JSX.Element | null;
export declare function IdeaVoting({ board }: {
    board: string;
}): import("preact/src").JSX.Element;
