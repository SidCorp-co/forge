// COPY of packages/core/src/conversations/tree-rules.ts (ISS-2141): core owns the original until a follow-up makes core re-export this file; tests/rules-parity.test.ts fails if the two drift.
// The pure, database-free guards of the channel receiver's tree (ISS-2039, REQ-143): they refuse only input that would lose or leak, and choose no placement.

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

export const keyOf = (text: string): string => fold(text);

export function personKeyOf(person: {
  userId: string | null;
  externalKey: string | null;
  adapter: string;
}): string | null {
  if (person.userId) return `user:${person.userId}`;
  if (person.externalKey) return `ext:${person.adapter}:${person.externalKey}`;
  return null;
}

export function namesPerson(
  p: { participantId: string; userId: string | null; externalKey: string | null; key: string },
  named: string,
): boolean {
  return (
    p.participantId === named || p.userId === named || p.externalKey === named || p.key === named
  );
}

const PROJECT_LIST_CAP = 5;

export function projectRefusalDetail(
  scope: readonly string[],
  named: string | undefined,
  placed: string | null | undefined,
): string {
  const suggest =
    placed && scope.includes(placed)
      ? `; this room's thread is placed under ${placed}: name \`project: ${placed}\``
      : '';
  const shown = scope.slice(0, PROJECT_LIST_CAP).join(', ');
  const rest =
    scope.length > PROJECT_LIST_CAP ? ` and ${scope.length - PROJECT_LIST_CAP} more` : '';
  const listed = suggest ? '' : `; it is about ${shown}${rest}`;
  const count =
    scope.length === 0 ? 'no project' : `${scope.length} project${scope.length === 1 ? '' : 's'}`;
  return named
    ? `project ${named} is not one this room is about (${count})${suggest}${listed}: \`project\` is a project id of the room`
    : `this room is about ${count} and the row names none${suggest}${listed}: \`project\` is a project id of the room`;
}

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

export function fingerprintOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function mayReplaceDecision(args: {
  standingDecidedByKey: string;
  newDecidedByKey: string;
  newDeciderIsProjectAdmin: boolean;
}): boolean {
  return args.standingDecidedByKey === args.newDecidedByKey || args.newDeciderIsProjectAdmin;
}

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

export const SUBJECT_FIELDS = ['issue', 'commit'] as const;

type Rooted = { id: string; projectId: string | null; fields: TreeFields };

const subjectValue = (fields: TreeFields, field: string): string =>
  String(fields[field] ?? '')
    .trim()
    .toLowerCase();

// Refused rather than taught, like a second ask: shown-after teaching left one issue on 11 roots (ISS-2109 D4).
export function rootSubjectRefusal(
  node: Rooted,
  before: Pick<Rooted, 'fields'> | null,
  openRoots: readonly Rooted[],
  path: string,
): TreeRefusal | null {
  for (const field of SUBJECT_FIELDS) {
    const value = subjectValue(node.fields, field);
    if (value === '' || (before && subjectValue(before.fields, field) === value)) continue;
    const held = openRoots.filter(
      (r) =>
        r.id !== node.id &&
        subjectValue(r.fields, field) === value &&
        (r.projectId === node.projectId || r.projectId === null || node.projectId === null),
    );
    const [first] = held;
    if (!first) continue;
    const others = held.length > 1 ? ` (and ${held.length - 1} more)` : '';
    return {
      code: 'TREE_ROOT_SUBJECT_HELD',
      path,
      detail: `open root ${first.id}${others} already carries ${field} ${node.fields[field]}: one case is one tree. Put this message under it (act attach with node ${first.id}, any kind) or change it (act update); a point already open joins it by act reparent with parent ${first.id}. A point about another case does not carry this ${field}`,
    };
  }
  return null;
}
