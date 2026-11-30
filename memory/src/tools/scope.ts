import type { Fact } from '../db/facts.js';
import { type Owner, SHARED } from '../db/manuals.js';

/** What one tool call may see: always the shared owner, plus the asking user's own. */
export interface Scope {
  owners: Owner[];
  /** The asking user's HA user id, when someone is signed in. */
  userId?: string;
}

/**
 * Home Assistant (2026.12+) puts the asking user's id in a tool call's `_meta`
 * under this key, but only for a server an app announced through discovery.
 */
export const META_USER_ID = 'io.home-assistant/user_id';

/**
 * The scope for a tool call, from the user id Home Assistant sends in `meta`.
 * Never from the model: a name it passed could be anyone's. Without an id
 * (nobody signed in, e.g. a voice satellite) only shared things are visible.
 */
export function scopeFor(meta: Record<string, unknown> | undefined): Scope {
  const userId = meta?.[META_USER_ID];
  if (typeof userId === 'string' && userId) return { owners: [SHARED, userId], userId };
  return { owners: [SHARED] };
}

export function canSee(scope: Scope, owner: Owner): boolean {
  return scope.owners.includes(owner);
}

/** A fact as the model sees it: whose it is as a flag, never a user id. */
export function presentFact<T extends Fact>(fact: T) {
  const { owner, ...rest } = fact;
  return { ...rest, personal: owner !== SHARED };
}
