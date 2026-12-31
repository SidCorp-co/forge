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

import type { WaitsOnParty } from '@forge/contracts/questions';
import type { WaitingKind } from '../db/schema.js';
import { handleGivenAnAct } from './park-outsider.js';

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
  /** The party the park's agent stated it waits on (ISS-1865); absent, `needs` is read as a fallback. */
  waitsOn?: { party: WaitsOnParty; who?: string | undefined } | undefined;
  /** The project's members other than its owner, by name: a name in `needs` is that person's wait (ISS-1936). */
  people?: readonly string[] | undefined;
  members?: readonly { userId: string; name: string }[] | undefined;
  owner?: { userId: string; name: string; handle?: string | undefined } | undefined;
  decider?: { userId: string; name: string } | undefined;
  outsiders?: readonly { name: string; handle?: string | undefined }[] | undefined;
}

/** Who owes a park's question, and why: the transition's answer says both (ISS-1292). */
export interface ParkOwed {
  blockerKind: ParkBlockerKind;
  because: string;
  /** The account that owes it where the park named one; absent, every project writer may answer. */
  askedOfUserId?: string;
  waitsOnName?: string;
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

const NAMES_THE_OWNER = /\bowner\b/i;

export const PARTY_LABEL: Record<WaitsOnParty, string> = {
  owner: 'the owner',
  ba: 'the BA',
  master: 'the master',
  peer: 'a peer',
  person: 'a person',
};

/** Roles other than the owner a park's words name as who supplies what it waits on (ISS-1865, ISS-1936). */
const OTHER_PARTY_WORDS =
  /\b(?:business analyst|product manager|project manager|designer|customer|client|invitee|admin(?:istrator)?(?!\s+(?:page|panel|dashboard|console|api|ui|screen|site|tool|role|rights|access|account|area|portal|endpoint|route|view|menu|token|key)\b))\b/i;
const OTHER_PARTY_ABBREVIATIONS = /\b(?:BA|PM)\b/;

/**
 * A clause naming the owner only to say he is not asked ("do not ask the owner", "no owner needed"):
 * no owner obligation, so it neither vetoes the other party named nor reads as one (ISS-1936, L-364).
 * Clauses end at `;` `.` `,` or a line break.
 */
const ASKING = String.raw`(?:ask\w*|need\w*|requir\w*|bother\w*|involv\w*|consult\w*|disturb\w*)`;
const NEGATED_BEFORE = new RegExp(
  String.raw`(?:\b(?:not|never|no|without|nor)\b|n't)\W+(?:\w+\W+){0,3}?${ASKING}\W+(?:(?:the|to|of|from|any|with|him|his)\W+){0,2}owner\b`,
  'i',
);
const NEGATED_AFTER = new RegExp(
  String.raw`\bowner\W+(?:(?:does|do|did|is|are|has|have|had|should|must|shall|will|would|can|could|may|ruled|said|decided|that|he|she|it|they|also|even|be)\W+){0,5}(?:need(?:n't|\s+not)\b|(?:not|never|\w+n't)\W+(?:(?:be|to)\W+){0,2}(?:${ASKING}|answer\w*|respond\w*))`,
  'i',
);
const NOT_THE_OWNER = /\b(?:not|no|never|without|except)\s+(?:the\s+)?owner\b/i;

const negatedFrom = (clause: string): number => {
  if (clause.search(/\bowner\b/i) < 0) return -1;
  const at = [NOT_THE_OWNER, NEGATED_BEFORE, NEGATED_AFTER]
    .map((re) => clause.search(re))
    .filter((i) => i >= 0);
  return at.length > 0 ? Math.min(...at) : -1;
};

const withoutNegatedOwner = (words: string): string =>
  words
    .split(/([;.,\n]+)/)
    .map((clause, i) => {
      if (i % 2 === 1) return clause;
      const from = negatedFrom(clause);
      return from < 0 ? clause : `${clause.slice(0, from)} `;
    })
    .join('');

const plain = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\u0111/gi, 'd')
    .toLowerCase();

/** The first of `people` (members other than the owner) whose name the words carry as a whole word. */
export function personNamedBy(
  text: string | null | undefined,
  people: readonly string[] | undefined,
): string | null {
  const words = plain(text ?? '');
  for (const name of people ?? []) {
    const n = plain(name).trim();
    if (n.length < 3) continue;
    const at = words.indexOf(n);
    const bounded = (i: number) => i < 0 || i >= words.length || !/\p{L}/u.test(words[i] ?? '');
    if (at >= 0 && bounded(at - 1) && bounded(at + n.length)) return name;
  }
  return null;
}

/**
 * The non-owner party a park's words name (the BA, a project or product manager, a designer, a
 * customer, or one of `people`), or null. A negated owner reference is set aside first, so "the BA
 * confirms; the owner does not need to answer" is the BA's; where the words still name the owner
 * after that, the owner is asked as before: the question is one a person owes. The abbreviations
 * match case-sensitively, so "5 pm" and "ba" in a word never name a party.
 */
export function otherPartyNamedBy(
  text: string | null | undefined,
  people?: readonly string[],
): string | null {
  const words = withoutNegatedOwner(text ?? '');
  if (NAMES_THE_OWNER.test(words)) return null;
  const spelled = OTHER_PARTY_WORDS.exec(words) ?? OTHER_PARTY_ABBREVIATIONS.exec(words);
  return spelled ? spelled[0] : personNamedBy(words, people);
}

/**
 * True where an answered hold waits on someone but the master (ISS-1739). The party the answer
 * stated decides; only where it stated none are its words read, against the closed list above and
 * the project's `people` where the caller has them.
 */
export const holdWaitsOnAPerson = (
  hold: { reason: string; waitsOn?: WaitsOnParty | undefined },
  people?: readonly string[],
) => (hold.waitsOn ? hold.waitsOn !== 'master' : namesAPersonWhoSupplies(hold.reason, people));

/**
 * True where an answered hold's words name a person as who supplies what it waits on: the
 * orchestrator or operator, the owner, or another party (ISS-1739). The master cannot supply what a
 * person holds, so such a hold stands as that person's wait and not as the master's act to resume.
 */
export const namesAPersonWhoSupplies = (
  text: string | null | undefined,
  people?: readonly string[],
): boolean =>
  namesTheOrchestrator(text) ||
  NAMES_THE_OWNER.test(withoutNegatedOwner(text ?? '')) ||
  otherPartyNamedBy(text, people) !== null;

const memberNamed = (name: string | null | undefined, f: ParkWaitFacts) => {
  const hit = personNamedBy(
    name,
    f.members?.map((m) => m.name),
  );
  if (hit) return f.members?.find((m) => m.name === hit);
  const words = (name ?? '').toLowerCase();
  return f.members?.find((m) => words.includes(m.userId.toLowerCase()));
};

const ownerNamed = (words: string | null | undefined, f: ParkWaitFacts) => {
  const names = f.owner
    ? [f.owner.name, f.owner.handle ?? ''].filter((n) => plain(n) !== 'owner')
    : [];
  return f.owner && personNamedBy(withoutNegatedOwner(words ?? ''), names) ? f.owner : undefined;
};

const unmatchedParty = (name: string): ParkOwed => ({
  blockerKind: 'master_or_peer',
  because: `it waits on ${name}, no project member, so no owner is asked`,
  waitsOnName: name,
});

const outsiderNamed = (f: ParkWaitFacts): ParkOwed | null => {
  const words = withoutNegatedOwner(f.needs ?? '');
  if (NAMES_THE_OWNER.test(words)) return null;
  const names = (f.outsiders ?? []).flatMap((o) => [o.name, o.handle ?? '']);
  const account = personNamedBy(words, names);
  const name = account ?? handleGivenAnAct(words);
  if (!name) return null;
  const read = account ? 'an account of the organisation' : `"${name}" given an act`;
  const owed = unmatchedParty(name);
  return { ...owed, because: `guessed from ${read} in needs: ${owed.because}` };
};

const askedOfMember = (f: ParkWaitFacts, asked: { userId: string; name: string }): ParkOwed => {
  // the park names its answerer: that is a person's question whatever its words say, and Needs you,
  // the waits list and the owner-wait hand-over ask only them (ISS-1863)
  const kind = f.waitingKind ? PERSON_OWES[f.waitingKind] : 'it waits on a person';
  return {
    blockerKind: 'human',
    because: `${kind}, and ${asked.name} owes it, so no other member is asked`,
    askedOfUserId: asked.userId,
  };
};

/** Who owes the question a park mints, and why. */
export function parkOwedBy(f: ParkWaitFacts): ParkOwed {
  if (f.awaitsMerge) return { blockerKind: 'machine', because: 'its own merge mark answers it' };
  if (f.askedOf) return askedOfMember(f, f.askedOf);
  if (f.waitsOn) {
    // the agent stated whom it waits on: that is the answer, and `needs` is not read (ISS-1865)
    const name = f.waitsOn.who?.trim() || PARTY_LABEL[f.waitsOn.party];
    if (
      f.waitsOn.party === 'owner' &&
      f.decider &&
      f.waitingKind === 'needs_decision' &&
      !f.waitsOn.who?.trim()
    ) {
      return {
        ...askedOfMember(f, f.decider),
        because: `a product decision is ${f.decider.name}'s as decider, not the owner's`,
      };
    }
    if (f.waitsOn.party === 'owner') {
      return f.owner
        ? { ...askedOfMember(f, f.owner), because: `it waits on ${name}, who owes it` }
        : { blockerKind: 'human', because: `it waits on ${name}, who owes it` };
    }
    const member =
      f.waitsOn.party === 'master'
        ? undefined
        : (memberNamed(f.waitsOn.who, f) ?? ownerNamed(f.waitsOn.who, f));
    if (member) return askedOfMember(f, member);
    if (f.waitsOn.party === 'ba' || f.waitsOn.party === 'person') return unmatchedParty(name);
    return {
      blockerKind: 'master_or_peer',
      because: `it waits on ${name}, so no owner is asked`,
    };
  }
  // no party stated: `needs` is read as a fallback, and the question says so with the word it matched
  const orchestrator = NAMES_THE_ORCHESTRATOR.exec(f.needs ?? '');
  if (orchestrator) {
    return {
      blockerKind: 'human',
      because: `guessed from "${orchestrator[0]}" in needs: the orchestrator supplies it`,
    };
  }
  const asked = NAMES_THE_OWNER.test(withoutNegatedOwner(f.needs ?? ''))
    ? undefined
    : memberNamed(f.needs, f);
  if (asked) return askedOfMember(f, asked);
  const owner = ownerNamed(f.needs, f);
  if (owner)
    return { ...askedOfMember(f, owner), because: `it waits on ${owner.name}, who owes it` };
  const party = otherPartyNamedBy(f.needs, f.people);
  if (party) {
    const label = f.people?.includes(party) ? party : `the ${party}`;
    return {
      blockerKind: 'master_or_peer',
      because: `guessed from "${party}" in needs: it waits on ${label}`,
      waitsOnName: label,
    };
  }
  const outsider = outsiderNamed(f);
  if (outsider) return outsider;
  if (
    f.owner &&
    f.waitingKind === 'needs_resource' &&
    NAMES_THE_OWNER.test(withoutNegatedOwner(f.needs ?? ''))
  ) {
    return {
      ...askedOfMember(f, f.owner),
      because: 'it waits on the owner, named in needs, who supplies it',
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
  // nothing stated and nothing read: the decider, else the owner, is the safe default the question names
  if (f.decider && f.waitingKind === 'needs_decision') {
    return {
      ...askedOfMember(f, f.decider),
      because: `the product decider ${f.decider.name} is asked`,
    };
  }
  const landed = named.length > 0 ? `; ${named.join(', ')} already landed, no wait` : '';
  const because = `the park gave no party, so the owner is asked${landed}`;
  return f.owner ? { ...askedOfMember(f, f.owner), because } : { blockerKind: 'human', because };
}
