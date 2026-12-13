import { createHash } from 'node:crypto';
import { type ImageField, WorkbenchImages } from '../shared/workbench-images.js';

type Card = { data: Record<string, unknown> };
type Payload = Record<string, unknown>;

// Apply after board scoping and guest projection. Neither the event ring nor
// callers that didn't opt into this encoding ever see a partial card.
export function packImages(event: string, payload: Payload, known: WorkbenchImages | ReadonlySet<string>) {
  if (event !== 'canvas-layout-update' && event !== 'canvas-node-update') return payload;
  const layout = payload.layout as { nodes: Card[] } | undefined;
  const imageFields: ImageField[] = [];
  const nodes = (layout?.nodes ?? [payload.node as Card]).map((node, index) => {
    let data: Card['data'] | undefined;
    for (const [field, value] of Object.entries(node.data)) {
      if (typeof value !== 'string' || value.length < 8192 || !value.includes('data:image/')) continue;
      const parts: ImageField[2] = [];
      let offset = 0;
      for (const match of value.matchAll(/data:image\/[\w.+-]+;base64,[A-Za-z0-9+/]+=*/g)) {
        const image = match[0];
        if (image.length < 8192) continue;
        const hash = createHash('sha256').update(image).digest('base64url');
        const reuse = known instanceof WorkbenchImages ? known.entries.has(hash) : known.has(hash);
        parts.push(value.slice(offset, match.index), reuse ? { hash } : { hash, image });
        if (known instanceof WorkbenchImages) known.remember(hash, image, true);
        offset = match.index + image.length;
      }
      if (!offset) continue;
      parts.push(value.slice(offset));
      imageFields.push([index, field, parts]);
      data ??= { ...node.data };
      data[field] = null;
    }
    return data ? { ...node, data } : node;
  });
  if (!imageFields.length) return payload;
  return { ...payload, imageFields, ...(layout ? { layout: { ...layout, nodes } } : { node: nodes[0] }) };
}

export function packPollImages<T extends { event: string; payload: Payload }>(req: Request, events: T[]) {
  const header = req.headers.get('x-pmx-images');
  if (header === null) return events;
  const known = new Set(header.split(','));
  return events.map((entry) => ({ ...entry, payload: packImages(entry.event, entry.payload, known) }));
}
