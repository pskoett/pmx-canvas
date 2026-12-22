export declare const IMAGE_MIME_MAP: Record<string, string>;
export declare class WorkbenchImages {
    readonly entries: Map<string, string>;
    private bytes;
    remember(hash: string, image: string, sender?: boolean): void;
}
export type ImageField = [index: number, field: string, parts: (string | {
    hash: string;
    image?: string;
})[]];
type Card = {
    data: Record<string, unknown>;
};
type Frame = {
    node?: Card;
    layout?: {
        nodes: Card[];
    };
    imageFields?: ImageField[];
};
export declare function restoreImages(payload: Frame, cache: WorkbenchImages): void;
export {};
