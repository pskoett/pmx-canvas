import { z } from 'zod';
import { peerMessages } from './peer-messages.js';
declare const messageRequest: z.ZodObject<{
    action: z.ZodEnum<{
        peers: "peers";
        send: "send";
        claim: "claim";
        mark: "mark";
    }>;
    target: z.ZodOptional<z.ZodUUID>;
    requestId: z.ZodOptional<z.ZodUUID>;
    message: z.ZodOptional<z.ZodString>;
    cardId: z.ZodOptional<z.ZodString>;
    replyTo: z.ZodOptional<z.ZodUUID>;
    id: z.ZodOptional<z.ZodUUID>;
}, z.core.$strip>;
/** One `canvas_messages` request: the sender is always the calling session. */
export type PeerMessageRequest = z.input<typeof messageRequest>;
export type PeerMessageResult = ReturnType<ReturnType<typeof peerMessages>['run']>;
export declare const DEFAULT_SESSION_TTL_SECONDS = 60;
export declare class LocalPeerSessions {
    private readonly byToken;
    private readonly mailbox;
    /** Expire lapsed leases first, so the mailbox never treats them as live. */
    private sweep;
    private live;
    private bearer;
    private static activeBoard;
    start(input: {
        label: string;
        source: string;
        agentId?: string;
        starterLabel?: string;
        ttlSeconds?: number;
    }): {
        session: string;
        board: string;
        expiresAt: number;
    };
    renew(token: string | undefined): {
        board: string;
        expiresAt: number;
    };
    /** Returns the board the session was bound to. */
    end(token: string | undefined): string;
    run(token: string | undefined, input: unknown): {
        board: string;
        result: {
            peers: {
                id: string;
                label: string;
                starterLabel?: string;
            }[];
            messages?: undefined;
            id?: undefined;
            status?: undefined;
        } | {
            messages: {
                createdAt: number;
                status: "expired" | "queued" | "received";
                from: {
                    id: string;
                    label: string;
                    starterLabel?: string;
                };
                to: {
                    id: string;
                    label: string;
                    starterLabel?: string;
                };
                message: string;
                cardId?: string;
                replyTo?: string;
                id: string;
            }[];
            peers?: undefined;
            id?: undefined;
            status?: undefined;
        } | {
            id: string;
            status: "expired" | "queued" | "received";
            peers?: undefined;
            messages?: undefined;
        };
    };
    /**
     * Human only: the live sessions bound to the active board, each with its
     * routing ID and mode, and the board's recent exchange including ended
     * sessions. Callers must authorize.
     */
    list(): {
        board: string | null;
        sessions: never[];
        messages: never[];
    } | {
        board: string;
        sessions: {
            expiresAt: number;
            starterLabel?: string | undefined;
            agentId?: string | undefined;
            session: string;
            route: string;
            mode: "off" | "own" | "shared";
            label: string;
            source: string;
        }[];
        messages: {
            createdAt: number;
            status: "expired" | "queued" | "received";
            from: {
                id: string;
                label: string;
                starterLabel?: string;
            };
            to: {
                id: string;
                label: string;
                starterLabel?: string;
            };
            message: string;
            cardId?: string;
            replyTo?: string;
            id: string;
        }[];
    };
    /** Human only: turn one active-board session's messages off or back on. Callers must authorize. */
    setMode(id: string, mode: 'off' | 'own'): {
        board: string | null;
        sessions: never[];
        messages: never[];
    } | {
        board: string;
        sessions: {
            expiresAt: number;
            starterLabel?: string | undefined;
            agentId?: string | undefined;
            session: string;
            route: string;
            mode: "off" | "own" | "shared";
            label: string;
            source: string;
        }[];
        messages: {
            createdAt: number;
            status: "expired" | "queued" | "received";
            from: {
                id: string;
                label: string;
                starterLabel?: string;
            };
            to: {
                id: string;
                label: string;
                starterLabel?: string;
            };
            message: string;
            cardId?: string;
            replyTo?: string;
            id: string;
        }[];
    };
}
export declare const localPeerSessions: LocalPeerSessions;
export {};
