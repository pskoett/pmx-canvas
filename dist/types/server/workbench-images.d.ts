import { WorkbenchImages } from '../shared/workbench-images.js';
type Payload = Record<string, unknown>;
export declare function packImages(event: string, payload: Payload, known: WorkbenchImages | ReadonlySet<string>): Payload;
export declare function packPollImages<T extends {
    event: string;
    payload: Payload;
}>(req: Request, events: T[]): T[];
export {};
