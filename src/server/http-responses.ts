export function logWorkbenchWarning(action: string, error: unknown, details?: Record<string, unknown>): void {
  console.warn(`[workbench] ${action}`, { error, ...(details ?? {}) });
}

/** Null means a non-empty body failed to parse — handlers must 400, not silently no-op. */
export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  let text = '';
  try {
    text = await req.text();
  } catch (error) {
    logWorkbenchWarning('readJson', error);
    return {};
  }

  if (!text.trim()) return {};

  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return value as Record<string, unknown>;
  } catch (error) {
    logWorkbenchWarning('readJson', error);
    return null;
  }
}

export function malformedJsonResponse(): Response {
  return responseJson({ ok: false, error: 'Malformed JSON body.' }, 400);
}

export function responseJson(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: {
      'Cache-Control': 'no-store',
    },
  });
}

// v0.4.0 (M4): every hand-written error response is a JSON envelope
// ({ ok: false, error }, same status codes) matching the registry dispatcher —
// consumers no longer need to branch on text/plain vs JSON error bodies.
export function responseText(text: string, status = 400): Response {
  return Response.json(
    { ok: false, error: text },
    {
      status,
      headers: {
        'Cache-Control': 'no-store',
      },
    },
  );
}
