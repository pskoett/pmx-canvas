import { z } from 'zod';
declare const input: z.ZodObject<{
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
export type AppInput = z.infer<typeof input>;
declare const app: z.ZodObject<{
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
    version: z.ZodNumber;
}, z.core.$strict>;
declare const compose: z.ZodObject<{
    version: z.ZodNumber;
    key: z.ZodString;
    scope: z.ZodLiteral<"compose">;
    prompt: z.ZodString;
    fields: z.ZodArray<z.ZodObject<{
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
    }, z.core.$strict>>;
    outputs: z.ZodDefault<z.ZodArray<z.ZodObject<{
        label: z.ZodString;
        formula: z.ZodArray<z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodEnum<{
            max: "max";
            "+": "+";
            "-": "-";
            "*": "*";
            "/": "/";
            min: "min";
        }>]>>;
    }, z.core.$strict>>>;
    columns: z.ZodDefault<z.ZodNumber>;
}, z.core.$strict>;
export type CardApp = z.infer<typeof app> | z.infer<typeof compose>;
export declare function calculate(formula: (number | string)[], shared: Map<string, number | null>): number | null;
export declare function cardApp(html: string): {
    key: string;
    prompt: string;
    scope: "shared" | "personal" | "sealed" | "poll";
    version: number;
    options?: string[] | undefined;
    max?: number | undefined;
} | {
    version: number;
    key: string;
    scope: "compose";
    prompt: string;
    fields: {
        key: string;
        prompt: string;
        scope: "shared" | "personal" | "sealed" | "poll";
        options?: string[] | undefined;
        max?: number | undefined;
    }[];
    outputs: {
        label: string;
        formula: (string | number)[];
    }[];
    columns: number;
} | {
    version: number;
    scope: "digest";
    prompt: string;
} | undefined;
export declare const appCommand: z.ZodObject<{
    card: z.ZodString;
    revision: z.ZodNumber;
    change: z.ZodOptional<z.ZodObject<{
        field: z.ZodOptional<z.ZodString>;
        expected: z.ZodNumber;
        value: z.ZodUnion<readonly [z.ZodNumber, z.ZodLiteral<"reveal">]>;
    }, z.core.$strict>>;
}, z.core.$strict>;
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
export {};
