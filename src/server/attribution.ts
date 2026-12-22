import { AsyncLocalStorage } from 'node:async_hooks';

export type AttributionActor = 'human' | 'agent' | 'system' | 'unknown';

export interface ActorAttribution {
  actor: AttributionActor;
  source: string;
  agentId?: string;
  displayName?: string;
}

/** Box directory scoped to a request, never the roster of attached viewers. */
export const edgeAuthorDirectory = new AsyncLocalStorage<
  (actor: ActorAttribution, subject?: string) => string | undefined
>();

export function namedEdgeActor(actor: ActorAttribution, subject?: string): ActorAttribution {
  const name = edgeAuthorDirectory.getStore()?.(actor, subject);
  return name && name !== actor.displayName ? { ...actor, displayName: name } : actor;
}

const actors = new AsyncLocalStorage<ActorAttribution | null>();

export function setCurrentActor(actor: ActorAttribution | null): void {
  actors.enterWith(actor);
}

export function withCurrentActor<T>(actor: ActorAttribution, action: () => T): T {
  return actors.run(actor, action);
}

/** Direct state/SDK writes are agents unless an operation installed a narrower context. */
export function currentActor(fallbackSource = 'sdk'): ActorAttribution {
  const current = actors.getStore();
  return current ? { ...current } : { actor: 'agent', source: fallbackSource };
}

export function unknownActor(): ActorAttribution {
  return { actor: 'unknown', source: 'unknown' };
}
