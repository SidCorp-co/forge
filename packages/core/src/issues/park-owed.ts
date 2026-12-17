// Who a park's question is owed by, read from what the park waits on (ISS-1127). A park's question was
// opened as `human` whatever it waited on, so a park on a resource, or on another issue's delivery,
// landed in the owner's Needs you though no person owed an act: epod ISS-63, parked at
// `needs_resource` on forge ISS-1125's production monitor. Only an answer or a decision a person owes
// is `human`; a merge mark answers its own question (`machine`); a resource, or another issue named in
// what the park needs that has not landed yet, is the project's master's to supply or to follow
// (`master_or_peer`), and the master's pass lists it (`questions/owed-to-agents.ts`). An issue named
// there that has landed, closed or been dropped is a reference, not a wait (ISS-1292): forge ISS-1291's
// decision park named ISS-1259, closed long before, as a runner version, and its question was minted
// for the master, so the person who owed the act was never asked.

import type { WaitingKind } from '../db/schema.js';

export type ParkBlockerKind = 'human' | 'machine' | 'master_or_peer';

export interface ParkWaitFacts {
  waitingKind?: WaitingKind | null | undefined;
  /** What the park says would settle it: an issue named there is what the park waits on. */
  needs?: string | undefined;
  /** The park waits on its own issue's merge mark, which answers its question. */
  awaitsMerge: boolean;
  /** Every issue prefix the parked issue answers to (its project's, held and active, and `ISS`). */
  prefixes: readonly string[];
  /** The parked issue's own sequence number: its own key is not another issue. */
  ownSeq: number;
  /** The sequence numbers of the issues `needs` names that have landed, closed or been dropped:
   *  each is a reference, never a delivery the park waits on (ISS-1292). */
  shipped: ReadonlySet<number>;
  /** The one member the park's question is asked of (ISS-1863): a person named, never every writer. */
  askedOf?: { userId: string; name: string } | undefined;
}

/** Who owes a park's question, and why: the transition's answer says both (ISS-1292). */
export interface ParkOwed {
  blockerKind: ParkBlockerKind;
  because: string;
  /** The account that owes it where the park named one; absent, every project writer may answer. */
  askedOfUserId?: string;
}

const PERSON_OWES: Record<WaitingKind, string> = {
  needs_answer: 'it waits on an answer a person owes',
  needs_decision: 'it waits on a decision a person owes',
  needs_resource: 'it waits on a resource',
};

/** The sequence number of a key {@link issuesNamedBy} returned. */
export const seqOfNamed = (key: string): number => Number(key.slice(key.lastIndexOf('-') + 1));

/** The other issues a park's words name, by key, in the prefixes its project answers to. */
export function issuesNamedBy(text: string, prefixes: readonly string[], ownSeq: number): string[] {
  if (prefixes.length === 0) return [];
  // prefixes are `[A-Z][A-Z0-9]{1,5}` (`lib/issue-ref.ts:validateIssuePrefix`), so none needs escaping
  const key = new RegExp(`\\b(${[...new Set(prefixes)].join('|')})-([1-9]\\d{0,9})\\b`, 'g');
  const named = new Set<string>();
  for (const m of text.matchAll(key)) {
    if (Number(m[2]) !== ownSeq) named.add(`${m[1]}-${m[2]}`);
  }
  return [...named];
}

/**
 * A park whose words name the orchestrator or the operator account as who supplies what it waits on
 * (ISS-1778): sidpeak ISS-199 parked at `needs_resource` for a read-only production role, waiting on
 * the orchestrator, and its question was minted for the project's own master, which cannot grant it,
 * so nothing reached the orchestrator for a day. Only a person's side holds what such a park names, so
 * it is a person's question and stands in Needs you, where the orchestrator reads it.
 */
const NAMES_THE_ORCHESTRATOR = /\b(?:orchestrator|operator)\b/i;

/** True where the words name the orchestrator or the operator: one matcher for a new park and an answered hold. */
export const namesTheOrchestrator = (text: string | null | undefined): boolean =>
  NAMES_THE_ORCHESTRATOR.test(text ?? '');

/** Who owes the question a park mints, and why. */
export function parkOwedBy(f: ParkWaitFacts): ParkOwed {
  if (f.awaitsMerge) return { blockerKind: 'machine', because: 'its own merge mark answers it' };
  if (f.askedOf) {
    // the park names its answerer: that is a person's question whatever its words say, and Needs you,
    // the waits list and the owner-wait hand-over ask only them (ISS-1863)
    const kind = f.waitingKind ? PERSON_OWES[f.waitingKind] : 'it waits on a person';
    return {
      blockerKind: 'human',
      because: `${kind}, and ${f.askedOf.name} owes it, so no other member is asked`,
      askedOfUserId: f.askedOf.userId,
    };
  }
  if (namesTheOrchestrator(f.needs)) {
    return {
      blockerKind: 'human',
      because: 'the orchestrator supplies it, so it stands in Needs you',
    };
  }
  if (f.waitingKind === 'needs_resource') {
    return {
      blockerKind: 'master_or_peer',
      because: 'it waits on a resource, which the master supplies or gets',
    };
  }
  const named = issuesNamedBy(f.needs ?? '', f.prefixes, f.ownSeq);
  const awaited = named.filter((key) => !f.shipped.has(seqOfNamed(key)));
  if (awaited.length > 0) {
    return {
      blockerKind: 'master_or_peer',
      because: `it waits on ${awaited.join(', ')} to land; the master follows`,
    };
  }
  const person = f.waitingKind ? PERSON_OWES[f.waitingKind] : 'it waits on a person';
  const landed = named.length > 0 ? `; ${named.join(', ')} already landed, no wait` : '';
  return { blockerKind: 'human', because: `${person}${landed}` };
}
