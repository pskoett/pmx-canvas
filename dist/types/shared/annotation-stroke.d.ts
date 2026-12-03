type Point = {
    x: number;
    y: number;
};
export declare function annotationPath(points: Point[], first?: number, end?: number): string;
/** Sample the same curve for cursor playback without sending the entire original stroke. */
export declare function strokeTrail(points: Point[]): Point[];
export {};
