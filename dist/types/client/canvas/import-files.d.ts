/**
 * Turn local files into nodes laid out in a grid around a world point — the
 * one implementation behind the viewport's drop zone and the empty state's
 * file picker. Images become image nodes (data URI), markdown becomes
 * markdown, other UTF-8 text a file node with the text inlined, and anything
 * else an attachment that keeps the original bytes.
 */
export declare function importFiles(files: File[], baseWx: number, baseWy: number, placement?: 'auto' | 'click'): Promise<void>;
