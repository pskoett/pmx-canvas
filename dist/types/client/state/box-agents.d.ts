/** A Box composer target: an agent this person started that has connected. */
export interface BoxAgent {
    value: string;
    label: string;
    attached: boolean;
    steerable: boolean;
    pendingSteers: number;
    polling: boolean;
}
/** On a Box the composer may steer only its sender's own agents, so its roster is theirs, not presence. */
export declare const myBoxAgents: import("@preact/signals-core").Signal<BoxAgent[]>;
export declare function watchMyBoxAgents(): () => void;
