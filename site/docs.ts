import { basename } from 'node:path';
import { Marked, type Tokens } from 'marked';
import { version } from '../package.json';

// Only the public user guides belong on the site. Keep their links relative to the Pages project.
const groups = {
  'Getting started': {
    'site/guide.md': 'Your first board',
    'Readme.md': 'Setup and sharing',
  },
  'Assistant setup': {
    'docs/agent-plugin.md': 'PMX Canvas plugin',
    'docs/amp-plugin.md': 'Amp plugin',
    'docs/chatgpt.md': 'ChatGPT on the web',
    'docs/codex.md': 'Codex',
    'skills/pmx-canvas/references/installing-pmx-canvas.md': 'Advanced installation',
  },
  'Sharing and hosting': {
    'docs/pi-roam.md': 'Share with Pi Roam',
    'docs/self-hosting.md': 'Host on your server',
    'docs/hosting-reference.md': 'Manage your server',
    'docs/personal-box.md': 'Personal Amp Box',
  },
  'Technical reference': {
    'docs/node-types.md': 'Card types',
    'docs/cli.md': 'Command line',
    'docs/mcp.md': 'MCP',
    'docs/http-api.md': 'HTTP API',
    'docs/sdk.md': 'Bun SDK',
    'docs/environment.md': 'Environment variables',
    'docs/api-stability.md': 'API stability',
  },
};

const repo = 'https://github.com/pskoett/pmx-canvas/blob/main/';
const pages = new Map<string, string>();
for (const source of Object.values(groups).flatMap(Object.keys)) {
  const name = source === 'site/guide.md' ? 'index' : source === 'Readme.md' ? 'local' : basename(source, '.md');
  pages.set(source, `${name}.html`);
}

for (const [source, file] of pages) {
  let markdown = await Bun.file(source).text();
  if (source === 'Readme.md') {
    const setup = markdown.indexOf('## Quick start: local Canvas');
    const plugins = markdown.indexOf('### Plugins');
    const mcp = markdown.indexOf('### MCP setup');
    const hosting = markdown.indexOf('## Self-host Canvas for live sharing');
    const join = markdown.indexOf('### Join a hosted board');
    const end = markdown.indexOf('## Documentation and development');
    if (setup < 0 || plugins <= setup || mcp <= plugins || hosting <= mcp || join <= hosting || end <= join) {
      throw new Error('Could not find the local setup sections in Readme.md');
    }
    // Keep installation and version-specific warnings in the plugin and hosting guides.
    markdown = `# Setup and sharing\n\n${markdown.slice(setup, plugins)}### Plugins

Plugins are optional and include the MCP connection. The [PMX Canvas plugin](docs/agent-plugin.md) works with clients that support Agent Plugins 1.0 and local MCP servers. For GitHub Copilot, [install from Awesome Copilot or directly from GitHub](docs/agent-plugin.md#github-copilot). For Amp, [start in an orb](docs/amp-plugin.md#start-in-an-orb).

${markdown.slice(mcp, hosting)}## Share a local board

The [Pi Roam plugin](docs/pi-roam.md) lets you invite someone to view, comment on or edit a board in your project folder. Guests join in their browser while Canvas and Pi Roam run on your computer. You don't need to host Canvas or share its local address.

## Self-host Canvas for live sharing

On your own server, run Canvas from source with [Docker Compose or Bun](docs/self-hosting.md). [Verify sign-in before sharing](docs/self-hosting.md#3-start-privately-and-verify-sign-in). You can also use a [personal Amp Box](docs/personal-box.md#set-up-the-deployment). Both options start with an empty workspace. Your local boards stay on your computer.

${markdown.slice(join, end)}`;
  }
  if (source === 'skills/pmx-canvas/references/installing-pmx-canvas.md') {
    markdown = markdown.replace('codex-app-adapter.md#setup', '../../../docs/codex.md');
  }
  if (source === 'docs/node-types.md') {
    markdown = markdown.replace(
      '# Node types',
      '# Card types\n\nA card holds one item on the canvas, like a note, a photo or a chart. The technical name for a card is a *node*. [See examples](../site/guide.md#what-else-can-a-card-hold) or [browse all card types](#overview).',
    );
  }
  if (Object.hasOwn(groups['Technical reference'], source)) {
    markdown = markdown.replace(
      /^# .+$/m,
      `$&\n\n[PMX Canvas ${version} release notes](https://github.com/pskoett/pmx-canvas/releases/tag/v${version})`,
    );
  }

  const sections: string[] = [];
  const ids = new Set<string>();
  let title = '';
  const parser = new Marked({
    renderer: {
      html: ({ text }) => Bun.escapeHTML(text),
      image: ({ text }) => Bun.escapeHTML(text),
      heading({ text, tokens, depth }: Tokens.Heading) {
        const name = Bun.escapeHTML(text.replace(/[`*]/g, ''));
        const base = text
          .toLowerCase()
          .replace(/[^\p{L}\p{N}_ -]/gu, '')
          .replaceAll(' ', '-');
        let id = base;
        for (let i = 1; ids.has(id); i++) id = `${base}-${i}`;
        ids.add(id);
        if (depth === 1) title = name;
        if (depth === 2) sections.push(`<a href="#${id}">${name}</a>`);
        return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>`;
      },
      link({ href, tokens }: Tokens.Link) {
        const text = this.parser.parseInline(tokens);
        const url = new URL(href, repo + source);
        if (!['https:', 'http:', 'mailto:'].includes(url.protocol)) return text;
        const path = url.href.split('#')[0];
        const local = path === repo ? '../' : pages.get(path.replace(repo, ''));
        const to = href.startsWith('#') ? href : local ? local + url.hash : url.href;
        return `<a href="${Bun.escapeHTML(to)}">${text}</a>`;
      },
    },
  });
  const article = parser.parse(markdown, { async: false });
  const guides = Object.entries(groups)
    .map(
      ([group, entries]) =>
        `<strong>${group}</strong>${Object.entries(entries)
          .map(
            ([path, label]) =>
              `<a href="${pages.get(path)}"${path === source ? ' aria-current="page"' : ''}>${label}</a>`,
          )
          .join('')}`,
    )
    .join('');

  await Bun.write(
    `dist/pages/docs/${file}`,
    `<!doctype html>
<html lang="en" data-theme="daylight">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} · PMX Canvas docs</title>
  <link rel="icon" href="../mark.svg" type="image/svg+xml">
  <link rel="preload" href="../fonts/ibm-plex-sans-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="../fonts/ibm-plex-sans-latin-600-normal.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="../fonts/ibm-plex-mono-latin-500-normal.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="../global.css">
  <link rel="stylesheet" href="../site.css">
  <link rel="stylesheet" href="./docs.css">
</head>
<body id="top">
  <header><nav class="wrap" aria-label="Main">
    <a class="brand" href="../"><img width="32" height="32" src="../mark.svg" alt="">PMX Canvas</a>
    <a class="nav-link" href="../#top">Try it</a>
    <a class="nav-link" href="./">Docs</a>
    <a class="browse" href="#guides">All guides ↓</a>
    <a class="github" href="https://github.com/pskoett/pmx-canvas"><img width="18" height="18" src="../github.svg" alt="">GitHub</a>
  </nav></header>
  <div class="wrap manual">
    <nav id="guides" aria-label="Documentation">${guides}</nav>
    <main>
      <a class="crumb" href="./">Documentation</a>
      ${sections.length ? `<details><summary>On this page</summary>${sections.join('')}</details>` : ''}
      ${article}
      <a class="back" href="#top">Back to top ↑</a>
    </main>
    <nav class="outline" aria-label="On this page"><strong>On this page</strong>${sections.join('')}</nav>
  </div>
</body>
</html>`,
  );
}
