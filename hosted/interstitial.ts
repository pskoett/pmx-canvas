import { oauthPage } from './oauth/page.js';

/** Keep session cookies on browser-only pauses in sign-in or approval. */
export function interstitial(title: string, body: string, status = 200, extra?: Headers) {
  const page = oauthPage(title, '', body);
  const headers = new Headers(extra);
  for (const [name, value] of Object.entries(page.headers)) headers.set(name, value);
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(page.html, { status, headers });
}
