import { z } from 'zod';
declare const app: z.ZodObject<{
    version: z.ZodNumber;
    key: z.ZodString;
    prompt: z.ZodString;
    scope: z.ZodEnum<{
        shared: "shared";
        personal: "personal";
        sealed: "sealed";
        poll: "poll";
    }>;
    options: z.ZodOptional<z.ZodArray<z.ZodString>>;
    max: z.ZodOptional<z.ZodNumber>;
}, z.core.$strict>;
export type CardApp = z.infer<typeof app>;
export declare function cardApp(html: string): {
    version: number;
    key: string;
    prompt: string;
    scope: "shared" | "personal" | "sealed" | "poll";
    options?: string[] | undefined;
    max?: number | undefined;
} | {
    version: number;
    scope: "digest";
    prompt: string;
} | null | undefined;
export declare const appCommand: z.ZodObject<{
    card: z.ZodString;
    revision: z.ZodNumber;
    change: z.ZodOptional<z.ZodObject<{
        expected: z.ZodNumber;
        value: z.ZodUnion<readonly [z.ZodNumber, z.ZodLiteral<"reveal">]>;
    }, z.core.$strict>>;
}, z.core.$strict>;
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
export {};
