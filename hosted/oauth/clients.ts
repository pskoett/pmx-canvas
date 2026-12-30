// Pin only the authorization-code grants and callbacks supported by this issuer.
export const copilotId = 'https://github.com/copilot/cli/client-metadata.json';
export const copilotDesktopId = 'https://github.com/copilot/desktop/client-metadata.json';
export const vscodeId = 'https://vscode.dev/oauth/client-metadata.json';
export const chatgptId = 'https://chatgpt.com/oauth/client.json';
export const copilotLauncher = (appLink: string) =>
  `https://github.com/copilot/app/launch?open=${encodeURIComponent(appLink)}`;
export const clients = [
  {
    name: 'Amp',
    id: 'amp-cli',
    callbacks: ['http://localhost:8976/oauth/callback', 'http://127.0.0.1:8976/oauth/callback'],
  },
  {
    name: 'GitHub Copilot',
    id: copilotId,
    callbacks: ['http://127.0.0.1/', 'http://127.0.0.1/callback', 'https://vscode.dev/redirect'],
  },
  { name: 'Claude Code', id: 'claude-code', callbacks: ['http://localhost/callback', 'http://127.0.0.1/callback'] },
  {
    name: 'Pi',
    id: 'https://pi.dev/oauth/client.json',
    callbacks: ['http://127.0.0.1/callback', 'http://localhost/callback'],
  },
  {
    name: 'Claude (web/desktop)',
    id: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
    callbacks: ['https://claude.ai/api/mcp/auth_callback'],
  },
  {
    name: 'ChatGPT',
    id: chatgptId,
    callbacks: ['https://chatgpt.com/connector_platform_oauth_redirect'],
  },
] as const;

export type ClientName = (typeof clients)[number]['name'];
// Claude Code in the desktop app and on the web connects through the claude.ai connector, not the CLI's client.
export const isClaude = (name?: string) => name === 'Claude Code' || name === 'Claude (web/desktop)';
export function clientName(id: string): ClientName | undefined {
  if (id === copilotDesktopId || id === vscodeId) return 'GitHub Copilot';
  if (id === 'https://claude.ai/oauth/claude-code-client-metadata') return 'Claude Code';
  if (/^https:\/\/ampcode\.com\/oauth\/client-metadata(?:\/[A-Za-z0-9_-]+)?\.json$/.test(id)) return 'Amp';
  return clients.find((c) => c.id === id)?.name;
}
