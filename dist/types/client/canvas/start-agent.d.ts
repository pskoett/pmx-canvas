export declare const showAgentLauncher: boolean;
/**
 * Start an Amp thread on the clicker's own Amp account with the selected cards
 * as its task. Locally the canvas runs their `amp` CLI; on a Box it opens
 * ampcode.com's composer prefilled, so they send it from their own session.
 */
export declare function startAmpAgent(nodeIds: string[]): Promise<void>;
