import { useEffect, useState } from 'preact/hooks';
import { isBoxWorkbench, isHostedWorkbench, visitBoard, workbenchFetch } from '../state/workbench-transport';

/** The page cannot link straight to an API path: the request needs this host's transport or headers. */
export const usesHostTransport = () => isHostedWorkbench() || isBoxWorkbench() || !!visitBoard;

export function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * Asset bytes travel through the host, not a localhost URL in the user's browser.
 * `undefined` while a hosted read is in flight, `null` once it failed.
 */
export function useWorkbenchAsset(path: string): string | null | undefined {
  const hosted = usesHostTransport() && path.startsWith('/');
  const [asset, setAsset] = useState<{ path: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!hosted) return;
    let cancelled = false;
    void workbenchFetch(path)
      .then(async (response) => {
        if (!response.ok) throw new Error(`Asset read failed: ${response.status}`);
        const url = await readDataUrl(await response.blob());
        if (!cancelled) setAsset({ path, url });
      })
      .catch((error: unknown) => {
        console.error('[workbench-asset]', error);
        if (!cancelled) setAsset({ path, url: null });
      });
    return () => {
      cancelled = true;
    };
  }, [path, hosted]);
  return hosted ? (asset?.path === path ? asset.url : undefined) : path;
}
