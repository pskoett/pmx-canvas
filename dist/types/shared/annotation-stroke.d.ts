type Point = {
    x: number;
    y: number;
};
export declare function annotationPath(points: Point[]): string;
/** Sample the same curve for cursor playback without sending the entire original stroke. */
export declare function strokeTrail(points: Point[]): Point[];
export {};
