import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
const viewport = { width: Number(process.argv[2]), height: Number(process.argv[3]) };
const html = await Bun.stdin.text();
const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium
  .launch({
    executablePath: process.env.CHROME_BIN || (existsSync(macChrome) ? macChrome : undefined),
    headless: !process.env.DISPLAY,
    chromiumSandbox: true,
    // Playwright opts into this lower-security fallback by default, even for untrusted cards.
    ignoreDefaultArgs: ['--enable-unsafe-swiftshader'],
    timeout: 8000,
    args: [
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ],
  })
  .catch(() => {
    throw new Error('Board image requires sandboxed Chromium. Set CHROME_BIN or install Playwright Chromium.');
  });
try {
  const page = await browser.newPage({ viewport, offline: true, serviceWorkers: 'block', acceptDownloads: false });
  page.setDefaultTimeout(5000);
  await page.context().route('**/*', (route) => route.abort());
  await page.context().routeWebSocket('**/*', (socket) => socket.close());
  await page.addInitScript(() => {
    for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection'])
      Object.defineProperty(window, name, { value: undefined });
  });
  // srcdoc frames inherit this policy and remain opaque-origin sandboxed frames.
  const policy = `default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'`;
  // Chrome 159 can crash creating srcdoc frames on the initial about:blank page. Commit an offline document first.
  await page.goto('data:text/html,<!doctype html>');
  await page.setContent(
    html.replace(
      '<head>',
      `<head><meta http-equiv="Content-Security-Policy" content="${policy}"><style>.bar{display:none!important}#stage{top:0!important}</style>`,
    ),
  );
  await page.locator('#world').waitFor({ state: 'attached' });
  // Allow the embedded viewers to mount after their frame load events.
  await page.waitForTimeout(350);
  const bytes = await page.screenshot({ type: 'jpeg', quality: 88, animations: 'disabled' });
  await Bun.write(Bun.stdout, bytes);
} finally {
  await browser.close();
}
