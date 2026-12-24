// COPY of packages/core/src/conversations/tree-rules.ts (ISS-2141): core owns the original until a follow-up makes core re-export this file; tests/rules-parity.test.ts fails if the two drift.
// The guards of the channel receiver's tree (ISS-2039, REQ-143), pure and database-free: what makes a
// statement a copy of the message, a field a pasted message, a person's key, a subject's key, who may
// replace a decision, and whom a row is visible to. Where a message belongs in the tree is the
// agent's analysis and none of these chooses it (`VISION: kernel-hard-policy-soft`): they refuse
// only the input that would lose or leak something. The refusals are `@forge/contracts/conversation-tree`.

import { createHash } from 'node:crypto';
import {
  TREE_ARCHIVE_IDLE_MS,
  TREE_LIMITS,
  type TreeFields,
  type TreeRefusal,
  type TreeVisibility,
} from '@forge/contracts/conversation-tree';

const fold = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}]+/gu, ' ')
    .trim();

export function statementCopies(statement: string, message: string): boolean {
  const s = fold(statement);
  const m = fold(message);
  if (m.length === 0) return false;
  if (s === m) return true;
  return m.length >= TREE_LIMITS.copyMinChars && s.includes(m);
}

export function statementCopiesRefusal(
  statement: string,
  message: string,
  path: string,
): TreeRefusal | null {
  if (!statementCopies(statement, message)) return null;
  return {
    code: 'TREE_STATEMENT_COPIES_MESSAGE',
    path,
    detail:
      'the statement is the message itself, folded for case and spacing: a node is your own understanding of what the message means in the project’s context, so say what it means and keep the exact words in the transcript, which the node names by id; identifiers, amounts and names go in `fields`',
  };
}

/** A structured value is an identifier, an amount or a name: one that is the whole message is a pasted message. */
export function fieldsRefusal(
  fields: TreeFields | undefined,
  message: string,
  path: string,
): TreeRefusal | null {
  if (!fields) return null;
  const m = fold(message);
  for (const [key, value] of Object.entries(fields)) {
    if (typeof value !== 'string') continue;
    if (m.length > 0 && fold(value) === m && m.length >= 3) {
      return {
        code: 'TREE_FIELD_IS_TEXT',
        path: `${path}/${key}`,
        detail: `field ${key} holds the whole message: fields keep exact identifiers, amounts and names, never the message; the transcript already keeps its text under its id`,
      };
    }
  }
  return null;
}

/** A subject or scope folded to one key, so "Refund  policy" and "refund policy." are one subject. */
export const keyOf = (text: string): string => fold(text);

/** The key a person is known by across channels: their account where Forge knows it, else the transport's id. */
export function personKeyOf(person: {
  userId: string | null;
  externalKey: string | null;
  adapter: string;
}): string | null {
  if (person.userId) return `user:${person.userId}`;
  if (person.externalKey) return `ext:${person.adapter}:${person.externalKey}`;
  return null;
}

/** A one-to-one room's rows are private to it; a group room's are shared with the project's other group rooms. */
export const visibilityOfShape = (shape: string): TreeVisibility =>
  shape === 'direct' ? 'private' : 'group';

export const askIsProjectWide = (personKey: string): boolean => personKey.startsWith('user:');
export const decisionIsProjectWide = (decidedByUserId: string | null): boolean =>
  decidedByUserId !== null;

export function visibleTo(
  viewer: { id: string; shape: string },
  row: { conversationId: string; visibility: TreeVisibility; projectWide: boolean },
): boolean {
  if (row.conversationId === viewer.id) return true;
  return row.projectWide && row.visibility === 'group' && viewer.shape !== 'direct';
}

/** A hash of a whole request, so a repeat with another body is told from a repeat of the same one. */
export function fingerprintOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/**
 * message says: a message that contradicts a decision does not replace it.
 */
export function mayReplaceDecision(args: {
  standingDecidedByKey: string;
  newDecidedByKey: string;
  newDeciderIsProjectAdmin: boolean;
}): boolean {
  return args.standingDecidedByKey === args.newDecidedByKey || args.newDeciderIsProjectAdmin;
}

/** The states a point can end in: only these take an archive marker. */
// status-tuple: differs — these are the two states a conversation tree point ends in, not ISSUE_TERMINAL_STATUSES (issue statuses)
export const ENDED_STATES = ['closed', 'dropped'] as const;
export const isEnded = (state: string): boolean =>
  (ENDED_STATES as readonly string[]).includes(state);

export function isArchived(
  row: { state: string; archiveMarkedAt: Date | null; lastTouchedAt: Date },
  now: Date,
): boolean {
  return (
    isEnded(row.state) &&
    row.archiveMarkedAt !== null &&
    now.getTime() - row.lastTouchedAt.getTime() >= TREE_ARCHIVE_IDLE_MS
  );
}

const tokensOf = (text: string): string[] =>
  fold(text)
    .split(' ')
    .filter((t) => t.length >= 3);

/**
 * Whether a case's words cover a decision's subject: at least half of the case's words (three letters
 * or more) are among the decision's subject and kind words. A looser match is the agent's reading,
 * which it makes from the decision's statement and conditions, never a rule fixed here.
 */
export function subjectCovers(
  decision: { subject: string; kind: string | null },
  caseWords: string,
): boolean {
  const wanted = tokensOf(caseWords);
  if (wanted.length === 0) return false;
  const held = new Set([...tokensOf(decision.subject), ...tokensOf(decision.kind ?? '')]);
  return wanted.filter((w) => held.has(w)).length * 2 >= wanted.length;
}

export type PrecedentMatch = 'kind' | 'subject' | 'person';

/**
 * How an effective decision matches a lookup. A lookup naming a kind or a subject finds the decisions
 * of that kind or on that subject, the person only ranking them first; a lookup naming only a person
 * finds what that person decided. Empty means the decision does not bear on the case.
 */
export function precedentMatchOf(
  decision: { kind: string | null; kindKey: string | null; subject: string; decidedByKey: string },
  query: {
    kind?: string | undefined;
    subject?: string | undefined;
    personKey?: string | undefined;
  },
): PrecedentMatch[] {
  const matched: PrecedentMatch[] = [];
  if (
    query.kind !== undefined &&
    decision.kindKey !== null &&
    decision.kindKey === keyOf(query.kind)
  ) {
    matched.push('kind');
  }
  if (query.subject !== undefined && subjectCovers(decision, query.subject))
    matched.push('subject');
  const named = query.kind !== undefined || query.subject !== undefined;
  const byPerson = query.personKey !== undefined && decision.decidedByKey === query.personKey;
  if (named && matched.length === 0) return [];
  if (byPerson) matched.push('person');
  return matched;
}

/** Kind first, then subject, then person: the order a lookup answers in. */
export const precedentRank = (matched: readonly PrecedentMatch[]): number =>
  (matched.includes('kind') ? 4 : 0) +
  (matched.includes('subject') ? 2 : 0) +
  (matched.includes('person') ? 1 : 0);

export function replacementRefusal(
  standing: {
    id: string;
    subject: string;
    basis: string;
    decidedByKey: string;
    decidedByLabel: string | null;
  } | null,
  req: { replaces?: string | undefined; basis: string; subject: string },
): TreeRefusal | null {
  if (!standing) {
    return req.replaces
      ? {
          code: 'TREE_DECISION_REPLACES_MISMATCH',
          path: '/replaces',
          detail: `${req.replaces} is not a decision that stands on "${req.subject}": none does, so record this one without \`replaces\``,
        }
      : null;
  }
  const by = standing.decidedByLabel ?? standing.decidedByKey;
  if (!req.replaces) {
    return {
      code: 'TREE_DECISION_REPLACES_MISSING',
      path: '/replaces',
      detail: `"${standing.subject}" already stands as decision ${standing.id}, decided by ${by}: a decision that replaces it names it, \`replaces: "${standing.id}"\`, so the ledger records what it replaced`,
    };
  }
  if (req.replaces !== standing.id) {
    return {
      code: 'TREE_DECISION_REPLACES_MISMATCH',
      path: '/replaces',
      detail: `${req.replaces} is not the decision that stands on "${standing.subject}": that is ${standing.id}, so name it`,
    };
  }
  if (req.basis !== 'stated' && standing.basis === 'stated') {
    return {
      code: 'TREE_DECISION_HOLDS',
      path: '/basis',
      detail: `"${standing.subject}" was stated by ${by} (decision ${standing.id}), and a precedent or an assumption of the agent does not replace what a person stated: it holds until they or an administrator state a new one`,
    };
  }
  return null;
}
