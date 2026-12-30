import { z } from 'zod';

// A data-only program. The trusted workbench owns the controls; no authored JS sees answers.
const key = z.string().regex(/^[\w-]{1,48}$/);
const version = z.number().int().positive();
const input = z.strictObject({
  key,
  prompt: z.string().min(1).max(240),
  scope: z.enum(['shared', 'personal', 'sealed', 'poll']),
  options: z.array(z.string().min(1).max(80)).min(2).max(16).optional(),
  max: z.number().int().min(1).max(100).optional(),
});
export type AppInput = z.infer<typeof input>;
const validInput = (v: AppInput) => Boolean(v.options) !== Boolean(v.max);
const app = input.extend({ version }).refine(validInput);
const operators = ['+', '-', '*', '/', 'min', 'max'] as const;
const output = z.strictObject({
  label: z.string().min(1).max(80),
  formula: z
    .array(z.union([z.number(), key, z.enum(operators)]))
    .min(1)
    .max(64),
});
const compose = z
  .strictObject({
    version,
    key,
    scope: z.literal('compose'),
    prompt: input.shape.prompt,
    fields: z.array(input.refine(validInput)).min(1).max(24),
    outputs: z.array(output).max(24).default([]),
    columns: z.number().int().min(1).max(4).default(1),
  })
  .refine(({ fields, outputs }) => {
    const names = new Set(fields.map((f) => f.key));
    if (names.size !== fields.length || operators.some((op) => names.has(op))) return false;
    const readable = new Set(fields.filter((f) => f.scope === 'shared').map((f) => f.key));
    return outputs.every(({ formula }) => {
      let depth = 0;
      for (const token of formula) {
        if (typeof token === 'number' || readable.has(token)) depth++;
        else if (!operators.some((op) => op === token) || --depth < 1) return false;
      }
      return depth === 1;
    });
  });
export type CardApp = z.infer<typeof app> | z.infer<typeof compose>;

// Postfix expressions have bounded work, no names outside this card and no JS evaluation.
export function calculate(formula: (number | string)[], shared: Map<string, number | null>) {
  const stack: number[] = [];
  for (const token of formula) {
    if (typeof token === 'number') stack.push(token);
    else if (shared.has(token)) {
      const value = shared.get(token);
      if (value == null) return null;
      stack.push(value);
    } else {
      const b = stack.pop()!,
        a = stack.pop()!;
      const result =
        token === '+'
          ? a + b
          : token === '-'
            ? a - b
            : token === '*'
              ? a * b
              : token === '/'
                ? a / b
                : token === 'min'
                  ? Math.min(a, b)
                  : Math.max(a, b);
      if (!Number.isFinite(result)) return null;
      stack.push(result);
    }
  }
  return Number(stack[0].toFixed(2));
}
const definition = z.union([
  app,
  compose,
  z.strictObject({
    version: z.number().int().positive(),
    scope: z.literal('digest'),
    prompt: z.string().min(1).max(240),
  }),
]);
export function cardApp(html: string) {
  const source = /^<script type="application\/pmx\+json">([^<]+)<\/script>$/.exec(html.trim());
  if (!source) return;
  try {
    return definition.safeParse(JSON.parse(source[1])).data;
  } catch {
    return;
  }
}
export const appCommand = z.strictObject({
  card: z.string().min(1),
  revision: z.number().int().nonnegative(),
  change: z
    .strictObject({
      field: key.optional(),
      expected: z.number().int().nonnegative(),
      value: z.union([z.number().int(), z.literal('reveal')]),
    })
    .optional(),
});
export type AppCommand = z.infer<typeof appCommand>;
export type FieldView = {
  ok: true;
  writable: boolean;
  facilitator: boolean;
  online: number;
  revision: number;
  value: number | null;
  count: number;
  totals: number[] | null;
  revealed: boolean;
  history: number[];
};
export type AppView = FieldView & {
  fields?: FieldView[];
  versions: number[];
  report: string;
  results: (number | null)[];
};
