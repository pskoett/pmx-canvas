export interface AgentTask {
    boardId: string;
    boardName: string;
    startedBy: string;
    instruction: string;
    cards: Array<{
        id: string;
        title: string;
    }>;
}
export declare const MAX_AGENT_INSTRUCTION = 4000;
export declare const MAX_AGENT_CARDS = 50;
/** The task an Amp thread receives. `connection` says how this agent reaches the board. */
export declare function agentTaskPrompt(task: AgentTask, connection: string): string;
/** Sanitized task input: the selected cards must exist on the board. */
export declare function agentTaskInput(raw: unknown, nodes: ReadonlyArray<{
    id: string;
    data: Record<string, unknown>;
}>): {
    instruction: string;
    cards: AgentTask['cards'];
};
export interface LocalAgentLaunch {
    consumer: string;
    label: string;
    threadId: string;
    threadUrl?: string;
}
/**
 * Run `amp -x` in the workspace with the board's MCP server, attach it as a
 * labelled board session, and once its first turn ends hand later steering to
 * the existing `pmx-canvas pump`, which continues the same thread per message.
 * Both processes are detached so a canvas restart does not cut a turn short.
 */
export declare function launchLocalAgent(input: {
    task: AgentTask;
    workspaceRoot: string;
    port: number;
    client: 'amp' | 'claude' | 'copilot';
}): Promise<LocalAgentLaunch>;
/** The board a launch targets must be the one the workbench is showing. */
export declare function activeBoardTask(raw: unknown, startedBy: string): AgentTask;
