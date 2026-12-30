import { useEffect, useRef, useState } from 'preact/hooks';
import { IconPause, IconPlay, IconSound, IconSoundOff } from '../icons';
import type { Model } from '../model-render';
import { viewport } from '../state/canvas-store';
import { isHostedWorkbench, isReadOnlyBoard, workbenchFetch } from '../state/workbench-transport';
import type { CanvasNodeState } from '../types';
import { attachmentPath, fileExtension, type AttachmentKind } from './attachments';
import { readDataUrl } from './use-workbench-asset';

const NOUN = { model: 'model', video: 'video', audio: 'audio file' };
const DAMAGED = 'The file may be damaged. The original is still attached.';
const UNPLAYABLE = 'The file may be damaged, or in a format this browser cannot play. The original is still attached.';

/** The attached original shown in its card, to docs/design/Previews.dc.html. */
export function AttachmentPreview({
  node,
  kind,
}: {
  node: CanvasNodeState;
  kind: Exclude<AttachmentKind, 'document'>;
}) {
  const [attempt, setAttempt] = useState(0);
  if (kind === 'other') return <NoPreview node={node} />;
  return (
    <LoadedPreview
      key={`${node.data.attachmentId}:${attempt}`}
      node={node}
      kind={kind}
      onRetry={() => setAttempt(attempt + 1)}
    />
  );
}

function NoPreview({ node }: { node: CanvasNodeState }) {
  const ext = fileExtension(node.data.title).toUpperCase();
  return (
    <div class="attachment-stage">
      <div class="attachment-message">
        <strong>{ext ? `No preview for ${ext} files` : 'No preview for this file'}</strong>
        <span>
          {isReadOnlyBoard()
            ? 'Download the original to open it.'
            : 'Download the original, or ask your agent to import it.'}
        </span>
      </div>
    </div>
  );
}

function LoadedPreview({
  node,
  kind,
  onRetry,
}: {
  node: CanvasNodeState;
  kind: 'model' | 'video' | 'audio';
  onRetry: () => void;
}) {
  const name = String(node.data.title ?? 'attachment');
  // The uploader chose the type. A blob: URL shares this page's origin, so only a plain media type may label it.
  const mime = /^(video|audio)\/[\w.+-]+$/i.exec(String(node.data.mime ?? ''))?.[0] ?? '';
  const path = attachmentPath(node.data.attachmentId);
  const size = Number(node.data.size ?? 0);
  const [progress, setProgress] = useState(0);
  const [file, setFile] = useState<{ blob: Blob; url: string } | null>(null);
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    let url: string | undefined;
    const read = async () => {
      const response = await workbenchFetch(path, { signal: abort.signal });
      if (!response.ok || !response.body) throw new Error(`Attachment read failed: ${response.status}`);
      const reader = response.body.getReader();
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let received = 0;
      for (let part = await reader.read(); !part.done; part = await reader.read()) {
        chunks.push(part.value);
        received += part.value.byteLength;
        if (!abort.signal.aborted) setProgress(size ? Math.min(1, received / size) : 0);
      }
      if (abort.signal.aborted) return;
      const blob = new Blob(chunks, { type: mime || 'application/octet-stream' });
      if (kind !== 'model' && isHostedWorkbench()) {
        // An MCP App's content policy allows media from data: URLs, not blob: ones.
        const dataUrl = await readDataUrl(blob);
        if (!abort.signal.aborted) setFile({ blob, url: dataUrl });
        return;
      }
      url = URL.createObjectURL(blob);
      setFile({ blob, url });
    };
    read().catch((error: unknown) => {
      if (abort.signal.aborted) return;
      console.error('[attachment-preview]', error);
      setFailure('Check your connection. The original is still attached.');
    });
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, mime, size, kind]);

  if (failure === 'unsupported') return <NoPreview node={node} />;
  if (failure)
    return (
      <div class="attachment-stage">
        <div class="attachment-message" role="status">
          <strong>This {NOUN[kind]} could not be opened</strong>
          <span>{failure}</span>
          <button type="button" class="attachment-retry" onClick={onRetry}>
            Try again
          </button>
        </div>
      </div>
    );
  return (
    <div class="attachment-stage" data-ready={ready}>
      {file &&
        (kind === 'model' ? (
          <ModelView blob={file.blob} name={name} onReady={() => setReady(true)} onFail={setFailure} />
        ) : (
          <Player
            {...file}
            kind={kind}
            name={name}
            onReady={() => setReady(true)}
            onFail={() =>
              setFailure(mime && document.createElement(kind).canPlayType(mime) === '' ? 'unsupported' : UNPLAYABLE)
            }
          />
        ))}
      {!ready && (
        <div class="attachment-message" role="status">
          Opening {name}
          <span class="attachment-progress">
            <i style={{ width: `${progress * 100}%` }} />
          </span>
        </div>
      )}
    </div>
  );
}

function ModelView({
  blob,
  name,
  onReady,
  onFail,
}: {
  blob: Blob;
  name: string;
  onReady: () => void;
  onFail: (detail: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const model = useRef<Model>();
  const angle = useRef({ yaw: 0.7, pitch: 0.42 });
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const drawn = useRef(false);
  const scale = viewport.value.scale;

  const draw = (turning = false) => {
    const el = canvas.current;
    if (!el || !model.current) return;
    // The board zooms with a CSS transform, so measure on screen to stay sharp.
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) return;
    // Bound both the multisampled WebGL buffer and each card's retained copy.
    const density = Math.min(
      window.devicePixelRatio || 1,
      2048 / Math.max(box.width, box.height),
      1024 / Math.sqrt(box.width * box.height),
    );
    const width = Math.max(1, Math.floor(box.width * density));
    const height = Math.max(1, Math.floor(box.height * density));
    if (!turning && el.width === width && el.height === height && drawn.current) return;
    if (el.width !== width) el.width = width;
    if (el.height !== height) el.height = height;
    model.current.draw(el, angle.current.yaw, angle.current.pitch);
    drawn.current = true;
  };

  useEffect(() => {
    let current = true;
    const open = async () => {
      // Only a 3D card needs three.js, so the SPA splits it like the Mermaid renderer.
      const { openModel, ModelError } = await import('../model-render');
      try {
        const opened = await openModel(blob);
        if (!current) return opened.dispose();
        model.current = opened;
        draw();
        onReady();
      } catch (error) {
        console.error('[model-preview]', error);
        if (current) onFail(error instanceof ModelError ? error.message : DAMAGED);
      }
    };
    open().catch((error: unknown) => {
      console.error('[model-preview]', error);
      if (current) onFail('Check your connection. The original is still attached.');
    });
    const resize = new ResizeObserver(() => draw());
    resize.observe(canvas.current!);
    return () => {
      current = false;
      resize.disconnect();
      model.current?.dispose();
      model.current = undefined;
      drawn.current = false;
    };
  }, [blob]);

  useEffect(() => {
    const timer = window.setTimeout(draw, 150);
    return () => window.clearTimeout(timer);
  }, [scale]);

  const turn = (yaw: number, pitch: number) => {
    angle.current = {
      yaw: angle.current.yaw + yaw,
      pitch: Math.max(-1.4, Math.min(1.4, angle.current.pitch + pitch)),
    };
    draw(true);
  };

  return (
    <canvas
      ref={canvas}
      class="attachment-model"
      tabIndex={0}
      role="img"
      aria-label={`3D model ${name}. Drag or use the arrow keys to turn it.`}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }}
      onPointerMove={(event) => {
        if (drag.current?.id !== event.pointerId) return;
        turn((drag.current.x - event.clientX) * 0.012, (event.clientY - drag.current.y) * 0.01);
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.id === event.pointerId) drag.current = null;
      }}
      onKeyDown={(event) => {
        const step = { ArrowLeft: [0.15, 0], ArrowRight: [-0.15, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] }[
          event.key
        ];
        if (!step) return;
        event.preventDefault();
        event.stopPropagation();
        turn(step[0]!, step[1]!);
      }}
    />
  );
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

function Player({
  blob,
  url,
  kind,
  name,
  onReady,
  onFail,
}: {
  blob: Blob;
  url: string;
  kind: 'video' | 'audio';
  name: string;
  onReady: () => void;
  onFail: () => void;
}) {
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    const element = media.current;
    return () => element?.pause();
  }, []);

  const toggle = () => {
    const element = media.current;
    if (!element) return;
    if (element.paused) element.play().catch((error: unknown) => console.error('[attachment-player]', error));
    else element.pause();
  };
  const events = {
    ref: media,
    src: url,
    preload: 'auto' as const,
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onTimeUpdate: () => setTime(media.current?.currentTime ?? 0),
    onDurationChange: () => setDuration(media.current?.duration ?? 0),
    onVolumeChange: () => setMuted(media.current?.muted ?? false),
    // Phones saving data stop here until someone presses Play.
    onLoadedMetadata: onReady,
    onError: onFail,
  };
  // A recording saved without its length reports Infinity and cannot be scrubbed.
  const seekable = Number.isFinite(duration) && duration > 0;

  return (
    <>
      <div class="attachment-media">
        {kind === 'video' ? (
          <video {...events} playsInline aria-label={name} onClick={toggle} />
        ) : (
          <>
            <audio {...events} />
            <Waveform
              blob={seekable && duration <= MAX_WAVEFORM_SECONDS ? blob : null}
              played={seekable ? time / duration : 0}
            />
          </>
        )}
      </div>
      <div
        class="attachment-controls"
        onKeyDown={(event) => {
          // Space plays and arrows seek here; they do not pan or walk the board.
          if (event.key === ' ' || event.key.startsWith('Arrow')) event.stopPropagation();
        }}
      >
        <button type="button" aria-label={`${playing ? 'Pause' : 'Play'} ${name}`} onClick={toggle}>
          {playing ? <IconPause size={14} /> : <IconPlay size={14} />}
        </button>
        <input
          type="range"
          min="0"
          max={seekable ? duration : 1}
          step="0.1"
          value={seekable ? time : 0}
          disabled={!seekable}
          aria-label={`Position in ${name}`}
          aria-valuetext={clock(time)}
          onInput={(event) => {
            if (!media.current) return;
            media.current.currentTime = Number(event.currentTarget.value);
            setTime(media.current.currentTime);
          }}
        />
        <span>{seekable ? `${clock(time)} / ${clock(duration)}` : clock(time)}</span>
        <button
          type="button"
          aria-label={`${muted ? 'Unmute' : 'Mute'} ${name}`}
          onClick={() => {
            if (media.current) media.current.muted = !media.current.muted;
          }}
        >
          {muted ? <IconSoundOff size={14} /> : <IconSound size={14} />}
        </button>
      </div>
    </>
  );
}

const BARS = 80;
// Decoding expands the whole file into memory: a small file can hold hours of speech.
const MAX_WAVEFORM_SECONDS = 600;

async function readPeaks(blob: Blob): Promise<number[]> {
  // Decoding resamples to the context's rate; a low one keeps long files small in memory.
  const audio = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(await blob.arrayBuffer());
  const samples = audio.getChannelData(0);
  const peaks = Array.from({ length: BARS }, () => 0);
  for (let i = 0; i < samples.length; i++) {
    const bar = Math.floor((i / samples.length) * BARS);
    peaks[bar] = Math.max(peaks[bar]!, Math.abs(samples[i]!));
  }
  const loudest = Math.max(...peaks) || 1;
  return peaks.map((peak) => peak / loudest);
}

/** Flat until decoded, and when a file is too long or cannot be decoded. */
function Waveform({ blob, played }: { blob: Blob | null; played: number }) {
  const [peaks, setPeaks] = useState<number[]>(() => Array.from({ length: BARS }, () => 0));
  useEffect(() => {
    if (!blob) return;
    let current = true;
    readPeaks(blob)
      .then((next) => {
        if (current) setPeaks(next);
      })
      .catch((error: unknown) => console.warn('[attachment-waveform]', error));
    return () => {
      current = false;
    };
  }, [blob]);
  return (
    <svg class="attachment-waveform" viewBox={`0 0 ${BARS * 5} 100`} preserveAspectRatio="none" aria-hidden="true">
      {peaks.map((peak, index) => {
        const height = Math.max(2, peak * 100);
        return (
          <rect
            key={index}
            class={index / BARS < played ? 'is-played' : undefined}
            x={index * 5 + 1}
            y={(100 - height) / 2}
            width="3"
            height={height}
          />
        );
      })}
    </svg>
  );
}
