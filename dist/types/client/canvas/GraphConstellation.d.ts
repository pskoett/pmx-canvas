import type { relationshipGroups } from './graph-model';
import type { Point } from './memory-layout';
type Link = {
    from: string;
    to: string;
    id: string;
    edges: readonly unknown[];
};
type Props = {
    groups: ReturnType<typeof relationshipGroups>;
    links: Link[];
    view: {
        camera: Point & {
            scale: number;
        };
        offsets: Map<string, Point>;
    };
    selected?: string;
    onActivate: (key?: string) => void;
    width: number;
};
/** All groups share a coordinate space. Authored board-pair links, including
 * bridges, are springs; a weaker anchor preserves the initial community shape. */
export declare function GraphConstellation({ groups, links, selected, onActivate, width, view }: Props): import("preact/src").JSX.Element;
export {};
