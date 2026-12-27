import { describe, expect, test } from 'bun:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const pluginRoot = resolve('plugins/pmx-canvas');
const adapterRoot = resolve('.github/extensions/pmx-canvas');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

describe('portable PMX Canvas plugin', () => {
  // Unmodified schemas from https://github.com/agentplugins/agent-plugins-spec/tree/v1.0.0/schemas/1.0.0
  for (const name of ['plugin', 'mcp']) {
    test(`${name}.json conforms to Agent Plugins 1.0.0`, () => {
      const schema = readJson(`tests/fixtures/agent-plugins/1.0.0/${name}.schema.json`);
      const validate = new AjvJsonSchemaValidator().getValidator(schema);
      const result = validate(readJson(resolve(pluginRoot, `${name}.json`)));
      expect(result.valid, result.errorMessage).toBe(true);
    });
  }

  test('packages MCP portably and the native panel only in the Copilot namespace', () => {
    const plugin = readJson(resolve(pluginRoot, 'plugin.json'));
    const mcp = readJson(resolve(pluginRoot, 'mcp.json'));
    const version = readJson('package.json').version;
    expect(plugin).toMatchObject({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: 'pmx-canvas',
      version,
    });
    expect(mcp).toEqual({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {
        'pmx-canvas': {
          type: 'stdio',
          command: 'bun',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: Agent Plugins expands this placeholder, not JavaScript.
          args: ['${PLUGIN_ROOT}/start-mcp.mjs'],
        },
      },
    });
    expect(readdirSync(resolve(pluginRoot, 'com.github.copilot/extensions'))).toEqual(['pmx-canvas']);
    expect(readJson(resolve(pluginRoot, 'runtime.json')).version).toBe(version);
    expect(readJson('package.json').files).toContain('plugins/pmx-canvas/');
  });

  test('generated copies cannot drift from the canonical adapter or version pin', () => {
    for (const file of ['extension.mjs', 'steering-delivery.mjs', 'runtime.mjs', 'runtime.json']) {
      expect(readFileSync(resolve(pluginRoot, 'com.github.copilot/extensions/pmx-canvas', file), 'utf8')).toBe(
        readFileSync(resolve(adapterRoot, file), 'utf8'),
      );
    }
    for (const file of ['runtime.mjs', 'runtime.json', 'start-mcp.mjs', 'tools.json', 'THIRD_PARTY_LICENSES.txt']) {
      expect(readFileSync(resolve(pluginRoot, file), 'utf8')).toBe(readFileSync(resolve(adapterRoot, file), 'utf8'));
    }
  });

  test('bundles the PMX brand logo at the required Copilot marketplace image path', () => {
    const plugin = readJson(resolve(pluginRoot, 'plugin.json'));
    expect(plugin.extensions?.['com.github.copilot']?.logo).toBe('assets/preview.png');
    const preview = readFileSync(resolve(pluginRoot, plugin.extensions['com.github.copilot'].logo));
    expect(preview.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(preview.readUInt32BE(16)).toBe(512);
    expect(preview.readUInt32BE(20)).toBe(512);
    expect(preview).toEqual(readFileSync(resolve('docs/design/plugin-logo.png')));
    expect(preview).not.toEqual(readFileSync(resolve('docs/screenshot.png')));
  });
});
