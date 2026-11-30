type CanvasWebViewBackend =
  | 'webkit'
  | 'chrome'
  | {
      type: 'chrome';
      url?: false;
      path?: string;
      argv?: string[];
      stdout?: 'inherit' | 'ignore';
      stderr?: 'inherit' | 'ignore';
    }
  | {
      type: 'chrome';
      url: string;
    }
  | {
      type: 'webkit';
      stdout?: 'inherit' | 'ignore';
      stderr?: 'inherit' | 'ignore';
    };

interface CanvasWebViewLike extends EventTarget {
  readonly url?: string;
  readonly title?: string;
  readonly loading?: boolean;
  navigate(url: string): Promise<void>;
  evaluate(expression: string): Promise<unknown>;
  screenshot(options?: Record<string, unknown>): Promise<Uint8Array | ArrayBuffer | Blob>;
  resize(width: number, height: number): Promise<void>;
  close(): void | Promise<void>;
}

interface CanvasWebViewConstructor {
  new (options?: {
    width?: number;
    height?: number;
    headless?: boolean;
    backend?: CanvasWebViewBackend;
    url?: string;
    dataStore?: 'ephemeral' | { directory: string };
  }): CanvasWebViewLike;
}

interface BunWithOptionalWebView {
  WebView?: CanvasWebViewConstructor;
}

// A COLD WebView launch on macOS regularly needs >5s (0.5.0 readiness: the
// default-backend start timed out, the immediate retry succeeded warm).
const DEFAULT_CANVAS_AUTOMATION_WEBVIEW_TIMEOUT_MS = 15_000;

export interface CanvasAutomationWebViewOptions {
  backend?: 'webkit' | 'chrome';
  width?: number;
  height?: number;
  chromePath?: string;
  chromeArgv?: string[];
  dataStoreDir?: string;
}

export interface CanvasAutomationWebViewStatus {
  supported: boolean;
  active: boolean;
  headlessOnly: true;
  url: string | null;
  backend: 'webkit' | 'chrome' | null;
  width: number | null;
  height: number | null;
  dataStoreDir: string | null;
  startedAt: string | null;
  lastError: string | null;
}

function getCanvasWebViewConstructor(): CanvasWebViewConstructor | null {
  return (Bun as typeof Bun & BunWithOptionalWebView).WebView ?? null;
}

function hasCanvasAutomationWebViewSupport(): boolean {
  return getCanvasWebViewConstructor() !== null;
}

function getDefaultCanvasAutomationWebViewBackend(): 'webkit' | 'chrome' {
  return process.platform === 'darwin' ? 'webkit' : 'chrome';
}

function normalizeCanvasAutomationWebViewOptions(
  input: CanvasAutomationWebViewOptions = {},
): Required<Pick<CanvasAutomationWebViewOptions, 'width' | 'height'>> &
  Pick<CanvasAutomationWebViewOptions, 'backend' | 'chromePath' | 'chromeArgv' | 'dataStoreDir'> {
  return {
    backend: input.backend,
    width:
      typeof input.width === 'number' && Number.isFinite(input.width) && input.width > 0
        ? Math.floor(input.width)
        : 1280,
    height:
      typeof input.height === 'number' && Number.isFinite(input.height) && input.height > 0
        ? Math.floor(input.height)
        : 800,
    chromePath: input.chromePath?.trim() || undefined,
    chromeArgv:
      Array.isArray(input.chromeArgv) && input.chromeArgv.length > 0
        ? input.chromeArgv.map((value) => value.trim()).filter((value) => value.length > 0)
        : undefined,
    dataStoreDir: input.dataStoreDir?.trim() || undefined,
  };
}

function resolveCanvasAutomationWebViewBackend(
  options: ReturnType<typeof normalizeCanvasAutomationWebViewOptions>,
): CanvasWebViewBackend {
  if (options.backend === 'webkit' && (options.chromePath || options.chromeArgv)) {
    throw new Error('Chrome-specific WebView options cannot be combined with the WebKit backend.');
  }

  if (options.backend === 'webkit' && process.platform !== 'darwin') {
    throw new Error('The WebKit Bun.WebView backend is only available on macOS. Use backend "chrome" instead.');
  }

  if (options.chromePath || options.chromeArgv) {
    return {
      type: 'chrome',
      ...(options.chromePath ? { path: options.chromePath } : {}),
      ...(options.chromeArgv ? { argv: options.chromeArgv } : {}),
    };
  }

  const backend = options.backend ?? getDefaultCanvasAutomationWebViewBackend();
  if (backend === 'webkit' && process.platform !== 'darwin') {
    throw new Error('The WebKit Bun.WebView backend is only available on macOS. Use backend "chrome" instead.');
  }

  return backend;
}

function detectCanvasAutomationWebViewBackendKind(backend: CanvasWebViewBackend): 'webkit' | 'chrome' {
  if (backend === 'webkit' || backend === 'chrome') return backend;
  return backend.type;
}

function getCanvasAutomationWebViewTimeoutMs(): number {
  const raw = Number.parseInt(process.env.PMX_CANVAS_WEBVIEW_TIMEOUT_MS ?? '', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_CANVAS_AUTOMATION_WEBVIEW_TIMEOUT_MS;
}

async function withCanvasAutomationWebViewTimeout<T>(task: Promise<T>, action: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      task,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(
              `Timed out after ${getCanvasAutomationWebViewTimeoutMs()}ms while ${action}. ` +
                'The Bun.WebView backend may be slow to launch or unavailable in this environment ' +
                '(the chrome backend is known-flaky on some hosts). On macOS prefer the webkit ' +
                'backend (start --backend webkit), or raise PMX_CANVAS_WEBVIEW_TIMEOUT_MS for a ' +
                'slow-but-available backend.',
            ),
          );
        }, getCanvasAutomationWebViewTimeoutMs());
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function wrapCanvasAutomationScript(script: string): string {
  return `(async () => {\n${script}\n})()`;
}

export function createWebViewAutomationManager() {
  let canvasAutomationWebView: CanvasWebViewLike | null = null;
  let canvasAutomationWebViewStatus: Omit<CanvasAutomationWebViewStatus, 'supported' | 'active' | 'headlessOnly'> = {
    url: null,
    backend: null,
    width: null,
    height: null,
    dataStoreDir: null,
    startedAt: null,
    lastError: null,
  };
  let canvasAutomationWebViewQueue: Promise<void> = Promise.resolve();
  async function closeCanvasAutomationWebViewInternal(): Promise<boolean> {
    if (!canvasAutomationWebView) return false;

    const view = canvasAutomationWebView;
    canvasAutomationWebView = null;
    canvasAutomationWebViewStatus = {
      ...canvasAutomationWebViewStatus,
      url: null,
      backend: null,
      width: null,
      height: null,
      dataStoreDir: null,
      startedAt: null,
    };

    await Promise.resolve(view.close());
    return true;
  }

  function runCanvasAutomationWebViewTask<T>(task: () => Promise<T>): Promise<T> {
    const result = canvasAutomationWebViewQueue.then(task);
    canvasAutomationWebViewQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function getCanvasAutomationWebViewStatus(): CanvasAutomationWebViewStatus {
    return {
      supported: hasCanvasAutomationWebViewSupport(),
      active: canvasAutomationWebView !== null,
      headlessOnly: true,
      ...canvasAutomationWebViewStatus,
    };
  }

  async function stopCanvasAutomationWebView(): Promise<boolean> {
    return runCanvasAutomationWebViewTask(async () => {
      try {
        return await closeCanvasAutomationWebViewInternal();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        canvasAutomationWebViewStatus = {
          ...canvasAutomationWebViewStatus,
          lastError: message,
        };
        throw error;
      }
    });
  }

  async function startCanvasAutomationWebView(
    url: string,
    options: CanvasAutomationWebViewOptions = {},
  ): Promise<CanvasAutomationWebViewStatus> {
    return runCanvasAutomationWebViewTask(async () => {
      const WebView = getCanvasWebViewConstructor();
      if (!WebView) {
        const message = `Bun.WebView is not available in this Bun runtime (Bun ${Bun.version}). Bun >=1.3.12 is required — the canvas itself keeps working; only WebView automation/screenshots are unavailable.`;
        canvasAutomationWebViewStatus = {
          ...canvasAutomationWebViewStatus,
          lastError: message,
        };
        throw new Error(message);
      }

      const normalized = normalizeCanvasAutomationWebViewOptions(options);
      const backend = resolveCanvasAutomationWebViewBackend(normalized);

      if (canvasAutomationWebView) {
        await closeCanvasAutomationWebViewInternal();
      }

      let view: CanvasWebViewLike | null = null;
      try {
        view = new WebView({
          width: normalized.width,
          height: normalized.height,
          headless: true,
          backend,
          dataStore: normalized.dataStoreDir ? { directory: normalized.dataStoreDir } : 'ephemeral',
        });
        await withCanvasAutomationWebViewTimeout(view.navigate(url), 'starting the workbench automation WebView');
      } catch (error) {
        canvasAutomationWebViewStatus = {
          ...canvasAutomationWebViewStatus,
          lastError: error instanceof Error ? error.message : String(error),
        };
        if (view) await Promise.resolve(view.close()).catch(() => undefined);
        throw error;
      }

      canvasAutomationWebView = view;
      canvasAutomationWebViewStatus = {
        url,
        backend: detectCanvasAutomationWebViewBackendKind(backend),
        width: normalized.width,
        height: normalized.height,
        dataStoreDir: normalized.dataStoreDir ?? null,
        startedAt: new Date().toISOString(),
        lastError: null,
      };

      return getCanvasAutomationWebViewStatus();
    });
  }

  function requireActiveCanvasAutomationWebView(): CanvasWebViewLike {
    if (!canvasAutomationWebView) {
      throw new Error('Canvas automation WebView is not active. Start it before issuing automation commands.');
    }
    return canvasAutomationWebView;
  }

  async function evaluateCanvasAutomationWebView(expression: string): Promise<unknown> {
    return runCanvasAutomationWebViewTask(async () =>
      withCanvasAutomationWebViewTimeout(
        requireActiveCanvasAutomationWebView().evaluate(expression),
        'evaluating JavaScript in the workbench automation WebView',
      ),
    );
  }

  async function resizeCanvasAutomationWebView(width: number, height: number): Promise<CanvasAutomationWebViewStatus> {
    return runCanvasAutomationWebViewTask(async () => {
      const normalizedWidth = Number.isFinite(width) && width > 0 ? Math.floor(width) : 1280;
      const normalizedHeight = Number.isFinite(height) && height > 0 ? Math.floor(height) : 800;
      await withCanvasAutomationWebViewTimeout(
        requireActiveCanvasAutomationWebView().resize(normalizedWidth, normalizedHeight),
        'resizing the workbench automation WebView',
      );
      canvasAutomationWebViewStatus = {
        ...canvasAutomationWebViewStatus,
        width: normalizedWidth,
        height: normalizedHeight,
      };
      return getCanvasAutomationWebViewStatus();
    });
  }

  async function screenshotCanvasAutomationWebView(options: Record<string, unknown> = {}): Promise<Uint8Array> {
    return runCanvasAutomationWebViewTask(async () => {
      const result = await withCanvasAutomationWebViewTimeout(
        requireActiveCanvasAutomationWebView().screenshot(options),
        'capturing a screenshot from the workbench automation WebView',
      );
      if (result instanceof Uint8Array) return result;
      if (result instanceof ArrayBuffer) return new Uint8Array(result);
      if (result instanceof Blob) return new Uint8Array(await result.arrayBuffer());
      throw new Error('Unexpected screenshot payload type from Bun.WebView.');
    });
  }

  return {
    getCanvasAutomationWebViewStatus,
    stopCanvasAutomationWebView,
    startCanvasAutomationWebView,
    evaluateCanvasAutomationWebView,
    resizeCanvasAutomationWebView,
    screenshotCanvasAutomationWebView,
  };
}
export const {
  getCanvasAutomationWebViewStatus,
  stopCanvasAutomationWebView,
  startCanvasAutomationWebView,
  evaluateCanvasAutomationWebView,
  resizeCanvasAutomationWebView,
  screenshotCanvasAutomationWebView,
} = createWebViewAutomationManager();
