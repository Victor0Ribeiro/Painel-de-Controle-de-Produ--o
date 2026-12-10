import { AsyncLocalStorage } from 'node:async_hooks';

/** Who is logged in for the current request: a collaborator (operator = badge = login). */
export interface Actor {
  id: number;
  name: string;
  registration: string;
}

const storage = new AsyncLocalStorage<Actor>();

/** Runs fn with `actor` as the current user, so events can record who did what. */
export function runAs<T>(actor: Actor, fn: () => T): T {
  return storage.run(actor, fn);
}

export function currentActor(): Actor | undefined {
  return storage.getStore();
}

export function actorLabel(actor: Actor): string {
  return `${actor.name} (crachá ${actor.registration})`;
}
