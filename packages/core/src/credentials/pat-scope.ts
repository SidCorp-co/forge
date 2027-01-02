import { AsyncLocalStorage } from 'node:async_hooks';

export interface CallerSeat {
  readonly kind: 'master' | 'release-job' | 'steward' | 'person' | 'other';
  readonly projectId: string | null;
  readonly what: string;
}

export interface NamedRun {
  readonly asked: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly boxRunId: string | null;
}

export type PatScope = {
  readonly projectIds: readonly string[] | null;
  readonly tokenId: string;
  /** The token's holder, whose acts this request's token and delegation describe. */
  readonly userId?: string;
  readonly agency?: 'human' | 'agent';
  /** The person the token acts for (`personalAccessTokens.onBehalfOf`). */
  readonly onBehalfOf?: string | null;
  /** The token's grant: names or `['*']`; null only for a box token stating none, which then holds no explicit permission. */
  readonly grant?: readonly string[] | null;
  readonly scopes?: readonly string[];
  readonly seat?: CallerSeat;
  readonly run?: NamedRun;
};

const storage = new AsyncLocalStorage<PatScope>();

export function runWithPatScope<T>(scope: PatScope, fn: () => T): T {
  return storage.run(scope, fn);
}

/**
 * Run `fn` outside this request's token (ISS-1313): a person's own word, kept and applied later as
 * his account, is weighed by his own role alone, never by the token of whoever's request applies it.
 */
export function outsideTokenScope<T>(fn: () => T): T {
  return storage.exit(fn);
}

/** The fenced project ids, or `null` when this request is not scope-fenced. */
export function fencedProjectIds(): readonly string[] | null {
  return storage.getStore()?.projectIds ?? null;
}

/** The run this request names by `x-forge-run` (its box run id, else core's), or null (ISS-2415). */
export function namedRunIdOfCall(): string | null {
  const run = storage.getStore()?.run;
  return run ? (run.boxRunId ?? run.runId) : null;
}

/** The token this request arrived on, or null for a session. */
export function currentPatScope(): PatScope | null {
  return storage.getStore() ?? null;
}

export interface Delegation {
  readonly agency: 'human' | 'agent' | null;
  readonly tokenId: string | null;
  readonly onBehalfOf: string | null;
}

/**
 * The credential an act by `userId` arrives on in this request, and whom it acts for. Only the
 * request's own holder is answered: a check or a record about anyone else carries no token.
 */
export function delegationOf(userId: string | null | undefined): Delegation {
  const scope = storage.getStore();
  if (!scope || !userId || scope.userId !== userId) {
    return { agency: null, tokenId: null, onBehalfOf: null };
  }
  return {
    agency: scope.agency ?? null,
    tokenId: scope.tokenId,
    onBehalfOf: scope.onBehalfOf ?? null,
  };
}

const settlements = new WeakMap<PatScope, Array<() => Promise<void>>>();

export function openActSettlement(scope: PatScope): void {
  settlements.set(scope, []);
}

export function holdUntilSettled(write: () => Promise<void>): boolean {
  const scope = storage.getStore();
  const held = scope ? settlements.get(scope) : undefined;
  if (!held) return false;
  held.push(write);
  return true;
}

export async function settleActsNow(): Promise<void> {
  const scope = storage.getStore();
  const held = scope ? settlements.get(scope) : undefined;
  for (const write of held?.splice(0) ?? []) await write();
}

export async function settleActs(scope: PatScope, made: boolean): Promise<void> {
  const held = settlements.get(scope);
  settlements.delete(scope);
  if (!made || !held) return;
  for (const write of held) await write();
}
