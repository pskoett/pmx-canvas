import { z } from 'zod';

// A data-only program. The trusted workbench owns the controls; no authored JS sees answers.
const app = z
  .strictObject({
    version: z.number().int().positive(),
    key: z.string().regex(/^[\w-]{1,48}$/),
    prompt: z.string().min(1).max(240),
    scope: z.enum(['shared', 'personal', 'sealed', 'poll']),
    options: z.array(z.string().min(1).max(80)).min(2).max(16).optional(),
    max: z.number().int().min(1).max(100).optional(),
  })
  .refine((v) => Boolean(v.options) !== Boolean(v.max));
export type CardApp = z.infer<typeof app>;
const definition = z.union([
  app,
  z.strictObject({
    version: z.number().int().positive(),
    scope: z.literal('digest'),
    prompt: z.string().min(1).max(240),
  }),
]);
// Ordinary HTML stays in the sandbox (undefined). A standalone but invalid
// declaration needs a diagnostic (null): a data script alone paints nothing.
export function cardApp(html: string) {
  const source = /^<script\s+type\s*=\s*(["']?)application\/pmx\+json\1\s*>([^<]*)<\/script\s*>$/i.exec(html.trim());
  if (!source) return;
  try {
    return definition.safeParse(JSON.parse(source[2])).data ?? null;
  } catch {
    return null;
  }
}
export const appCommand = z.strictObject({
  card: z.string().min(1),
  revision: z.number().int().nonnegative(),
  change: z
    .strictObject({
      expected: z.number().int().nonnegative(),
      value: z.union([z.number().int(), z.literal('reveal')]),
    })
    .optional(),
});
export type AppCommand = z.infer<typeof appCommand>;
export type AppView = {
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
  versions: number[];
  report: string;
};
