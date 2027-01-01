import type { CardApp } from '../../shared/card-app.js';
export declare function LinkedDigest({ card, prompt }: {
    card: string;
    prompt: string;
}): import("preact/jsx-runtime").JSX.Element;
export declare function AppControls({ spec, board, card, revision, }: {
    spec: CardApp;
    board: string;
    card: string;
    revision: number;
}): import("preact/jsx-runtime").JSX.Element | null;
