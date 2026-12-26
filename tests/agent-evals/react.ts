import assert from 'node:assert/strict';
import { z } from 'zod';
import { normalizeAndValidateJsonRenderSpec } from '../../src/json-render/server.js';

const files = Bun.argv.slice(2);
assert(files.length, 'Pass one or more React spec JSON files');
for (const file of files) {
  const input: unknown = await Bun.file(file).json();
  try {
    const { root, elements } = normalizeAndValidateJsonRenderSpec(input);
    const card = z
      .object({
        type: z.literal('Card'),
        props: z.object({ title: z.literal('Release') }),
        children: z.array(z.string()),
      })
      .parse(elements[root]);
    const button = z.object({
      type: z.literal('Button'),
      props: z.object({ label: z.literal('Approve'), variant: z.literal('primary') }),
    });
    assert(
      card.children.some((key) => button.safeParse(elements[key]).success),
      'Missing primary Approve button inside Release',
    );
    console.log(JSON.stringify({ file, passed: 1, total: 1 }));
  } catch (error) {
    console.log(JSON.stringify({ file, passed: 0, total: 1, reason: String(error) }));
    process.exitCode = 1;
  }
}
