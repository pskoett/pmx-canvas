import { z } from 'zod';
/** Old standalone edges can name a product directly. Other writer IDs are not display names. */
export declare function edgeAuthorName(actor?: {
    actor: string;
    source: string;
    agentId?: string;
    displayName?: string;
}): string | undefined;
/** Count each already-linked local pair once, regardless of direction or kind. */
export declare function selectionLinks(ids: string[], edges: Iterable<{
    from: string;
    to: string;
    toBoardId?: string;
}>): {
    missing: number;
    hasPair: (i: number, j: number) => boolean;
};
export declare const relationKindSchema: z.ZodString;
export declare const relationReasonSchema: z.ZodString;
export declare const relationDefinitionSchema: z.ZodObject<{
    kind: z.ZodString;
    ink: z.ZodEnum<{
        supports: "supports";
        contradicts: "contradicts";
        cites: "cites";
        derived: "derived";
        informs: "informs";
        related: "related";
    }>;
    directed: z.ZodBoolean;
}, z.core.$strict>;
export declare const relationVocabularySchema: z.ZodArray<z.ZodObject<{
    kind: z.ZodString;
    ink: z.ZodEnum<{
        supports: "supports";
        contradicts: "contradicts";
        cites: "cites";
        derived: "derived";
        informs: "informs";
        related: "related";
    }>;
    directed: z.ZodBoolean;
}, z.core.$strict>>;
export type RelationDefinition = z.infer<typeof relationDefinitionSchema>;
export declare const relationPresetSchema: z.ZodObject<{
    id: z.ZodString;
    name: z.ZodString;
    vocabulary: z.ZodArray<z.ZodObject<{
        kind: z.ZodString;
        ink: z.ZodEnum<{
            supports: "supports";
            contradicts: "contradicts";
            cites: "cites";
            derived: "derived";
            informs: "informs";
            related: "related";
        }>;
        directed: z.ZodBoolean;
    }, z.core.$strict>>;
}, z.core.$strict>;
export type RelationPreset = z.infer<typeof relationPresetSchema>;
export declare const RELATION_KINDS: RelationDefinition[];
export declare const RELATION_PRESETS: Record<string, RelationDefinition[]>;
export declare function relationPreset(vocabulary?: RelationDefinition[]): string | null;
export declare function relationKind(edge: {
    kind?: string;
    type?: string;
}): string;
/** Direction is semantic, not inferred from ink or arrow decoration. */
export declare function relationSourceEnd(edge: {
    kind?: string;
    type?: string;
}): 'from' | 'to' | null;
export declare function relationDefinition(edge: {
    kind?: string;
    type?: string;
}, vocabulary?: RelationDefinition[]): RelationDefinition;
/** Keep the authored label and the explanation, rather than treating a label as a kind. */
export declare function relationText(edge: {
    kind?: string;
    type?: string;
    label?: string | null;
    reason?: string;
}): string;
