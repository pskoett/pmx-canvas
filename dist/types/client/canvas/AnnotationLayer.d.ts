import type { CanvasAnnotation } from '../types';
export declare function annotationPaint(color: string): string;
export declare function InkPicker({ color, onChange }: {
    color: string;
    onChange: (ink: string) => void;
}): import("preact/src").JSX.Element;
export declare function AnnotationLayer({ annotations }: {
    annotations: CanvasAnnotation[];
}): import("preact/src").JSX.Element | null;
