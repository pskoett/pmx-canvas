import type { Database } from 'bun:sqlite';
import { type AppCommand, type AppView } from '../shared/card-app.js';
export type AppActor = {
    subject: string;
    role: 'read' | 'comment' | 'edit';
    facilitator: boolean;
};
export declare function interact(db: Database, board: string, html: string, actor: AppActor, command: AppCommand): AppView;
