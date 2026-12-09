import type { ComponentChildren } from 'preact';
/** The dock owns resizing and collapse; Map owns its selection and actions. */
export declare function MemoryInspector({ children, initiallyCollapsed, reveal, }: {
    children: ComponentChildren;
    initiallyCollapsed?: boolean;
    reveal?: number;
}): import("preact").JSX.Element;
