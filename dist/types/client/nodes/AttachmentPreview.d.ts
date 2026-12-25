import type { CanvasNodeState } from '../types';
import { type AttachmentKind } from './attachments';
/** The attached original shown in its card, to docs/design/Previews.dc.html. */
export declare function AttachmentPreview({ node, kind, }: {
    node: CanvasNodeState;
    kind: Exclude<AttachmentKind, 'document'>;
}): import("preact/src").JSX.Element;
