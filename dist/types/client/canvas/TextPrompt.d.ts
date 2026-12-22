import type { ComponentChildren } from 'preact';
/**
 * In-canvas replacement for `window.prompt`, which embedded browser panes
 * silently no-op (a Shift+F that "does nothing") and no test can drive. One
 * request at a time; a new ask cancels the previous one.
 */
interface TextPromptRequest {
    title: string;
    /** Null turns the prompt into a confirmation with Cancel focused first. */
    placeholder: string | null;
    description?: string;
    accessory?: ComponentChildren;
    maxLength?: number;
    /** Prefilled (and pre-selected) value — edit flows start from the current text. */
    initial: string;
    /** Submitting an empty field resolves '' instead of null — "clear the value" flows. */
    allowEmpty: boolean;
    confirm: string;
    /** Bumped per ask so consecutive requests get a FRESH input element. */
    seq: number;
    resolve: (value: string | null) => void;
}
export declare const textPromptRequest: import("@preact/signals-core").Signal<TextPromptRequest | null>;
export declare function askText(title: string, placeholder: string | null, opts?: {
    initial?: string;
    allowEmpty?: boolean;
    confirm?: string;
    description?: string;
    maxLength?: number;
    accessory?: ComponentChildren;
}): Promise<string | null>;
export declare function cancelTextPrompt(): void;
export declare function TextPrompt(): import("preact").JSX.Element | null;
export {};
