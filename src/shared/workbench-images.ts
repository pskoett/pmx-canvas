export const IMAGE_MIME_MAP: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
};

// A transport owns its dictionary. Only the first 24 MiB / 32 images are
// retained so poll headers stay small and SSE peers never disagree on eviction.
export class WorkbenchImages {
  readonly entries = new Map<string, string>();
  private bytes = 0;

  remember(hash: string, image: string, sender = false) {
    if (this.entries.has(hash) || this.entries.size >= 32 || this.bytes + image.length > 24 * 1024 * 1024) return;
    this.entries.set(hash, sender ? '' : image);
    this.bytes += image.length;
  }
}

export type ImageField = [index: number, field: string, parts: (string | { hash: string; image?: string })[]];
type Card = { data: Record<string, unknown> };
type Frame = { node?: Card; layout?: { nodes: Card[] }; imageFields?: ImageField[] };

// Only mutate decoded wire objects. Never interpret user-supplied node data as references.
export function restoreImages(payload: Frame, cache: WorkbenchImages) {
  if (!payload.imageFields) return;
  for (const [index, field, parts] of payload.imageFields) {
    const node = payload.node ?? payload.layout!.nodes[index]!;
    node.data[field] = parts
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part.image) cache.remember(part.hash, part.image);
        const image = part.image ?? cache.entries.get(part.hash);
        if (!image) throw new Error('Missing workbench image');
        return image;
      })
      .join('');
  }
  delete payload.imageFields;
}
