// Each registration belongs to one client surface and its own credential store.
// Pin only the authorization-code grants and callbacks supported by this issuer.
export const clients = [
  {
    name: 'Amp',
    id: 'amp-cli',
    callbacks: ['http://localhost:8976/oauth/callback', 'http://127.0.0.1:8976/oauth/callback'],
  },
  {
    name: 'Copilot (VS Code)',
    id: 'https://vscode.dev/oauth/client-metadata.json',
    callbacks: ['http://127.0.0.1:33418/', 'https://vscode.dev/redirect'],
  },
  {
    name: 'Copilot CLI',
    id: 'https://github.com/copilot/cli/client-metadata.json',
    callbacks: ['http://127.0.0.1/', 'http://127.0.0.1/callback'],
  },
  { name: 'Claude Code', id: 'claude-code', callbacks: ['http://localhost/callback', 'http://127.0.0.1/callback'] },
  {
    name: 'Claude (web/desktop)',
    id: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
    callbacks: ['https://claude.ai/api/mcp/auth_callback'],
  },
  {
    name: 'ChatGPT',
    id: 'https://chatgpt.com/oauth/client.json',
    callbacks: ['https://chatgpt.com/connector_platform_oauth_redirect'],
  },
] as const;

export type ClientName = (typeof clients)[number]['name'];
export function clientName(id: string): ClientName | undefined {
  if (id === 'https://claude.ai/oauth/claude-code-client-metadata') return 'Claude Code';
  if (/^https:\/\/ampcode\.com\/oauth\/client-metadata(?:\/[A-Za-z0-9_-]+)?\.json$/.test(id)) return 'Amp';
  return clients.find((c) => c.id === id)?.name;
}
