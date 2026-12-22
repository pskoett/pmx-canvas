import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { useFocusTrap } from './use-focus-trap';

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

export const textPromptRequest = signal<TextPromptRequest | null>(null);
let promptSeq = 0;

export function askText(
  title: string,
  placeholder: string | null,
  opts: {
    initial?: string;
    allowEmpty?: boolean;
    confirm?: string;
    description?: string;
    maxLength?: number;
    accessory?: ComponentChildren;
  } = {},
): Promise<string | null> {
  return new Promise((resolve) => {
    textPromptRequest.value?.resolve(null);
    promptSeq += 1;
    textPromptRequest.value = {
      seq: promptSeq,
      title,
      placeholder,
      description: opts.description,
      accessory: opts.accessory,
      maxLength: opts.maxLength,
      initial: opts.initial ?? '',
      allowEmpty: placeholder === null || !!opts.allowEmpty,
      confirm: opts.confirm ?? 'Add',
      resolve,
    };
  });
}

function settle(value: string | null): void {
  const request = textPromptRequest.value;
  textPromptRequest.value = null;
  request?.resolve(value);
}

export function cancelTextPrompt() {
  settle(null);
}

export function TextPrompt() {
  const request = textPromptRequest.value;
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, request !== null, { initial: inputRef });

  useEffect(() => {
    if (!request) return;
    // Esc closes the dialog wherever focus sits (a click can move focus off the
    // input, and the global shortcut layer must never see this Esc). Focus and
    // the prefill are NOT here: an effect runs a frame after the dialog paints,
    // and a key (or a test's fill) inside that gap lands on the wrong target.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      settle(null);
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [request]);

  if (!request) return null;

  const submit = () => {
    const value = inputRef.current?.value.trim() ?? '';
    settle(value ? value : request.allowEmpty ? '' : null);
  };

  return (
    <div class="text-prompt-backdrop" onPointerDown={() => settle(null)}>
      <div
        ref={dialogRef}
        class="text-prompt"
        role="dialog"
        aria-modal="true"
        aria-label={request.title}
        aria-describedby={request.description ? 'text-prompt-description' : undefined}
        data-testid="text-prompt"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div class="text-prompt-title">{request.title}</div>
        {request.description && (
          <div id="text-prompt-description" class="text-prompt-description">
            {request.description}
          </div>
        )}
        {request.accessory}
        {request.placeholder !== null && (
          <input
            // A fresh element per ask (so defaultValue applies) focused in the
            // ref callback, which Preact runs synchronously during commit — the
            // dialog is never on screen unfocused.
            key={request.seq}
            ref={(el) => {
              inputRef.current = el;
              if (!el) return;
              el.focus();
              // Edit flows prefill — selecting it lets a retype replace in one stroke.
              if (request.initial) el.select();
            }}
            class="text-prompt-input"
            type="text"
            defaultValue={request.initial}
            placeholder={request.placeholder}
            aria-label={request.title}
            maxLength={request.maxLength}
            onKeyDown={(e) => {
              // Contained: the global shortcut layer must not see these.
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                submit();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                settle(null);
              }
            }}
          />
        )}
        <div class="text-prompt-actions">
          <button type="button" class="text-prompt-cancel" onClick={() => settle(null)}>
            Cancel
          </button>
          <button type="button" class="text-prompt-confirm" onClick={submit}>
            {request.confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
