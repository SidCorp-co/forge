import { and, eq, inArray } from 'drizzle-orm';
import { db as defaultDb } from '../db/client.js';
import { issues } from '../db/schema.js';
import type { ChangeRequestLinkKind, ChangeRequestReading } from '../db/schema-repo-projection.js';
import { ISS_SEQ_MAX, LEGACY_ISSUE_PREFIX } from '../lib/issue-ref.js';
import { heldIssuePrefixes, type IssueRefReader } from './issue-prefix-read.js';

const SEGMENT_LEAD_SHAPE = /^([A-Za-z][A-Za-z0-9]{1,5})-(\d{1,10})(?:[-_.]|$)/;

interface IssueReference {
  prefix: string;
  issSeq: number;
}

interface BranchReference extends IssueReference {
  from: 'lead' | 'tail';
}

function inRange(issSeq: number): boolean {
  return Number.isInteger(issSeq) && issSeq >= 1 && issSeq <= ISS_SEQ_MAX;
}

/** A digit suffix after the key (a run's attempt, `fix/x-iss-50-2`) is no second key. */
const DELIVERY_BRANCH_SHAPE =
  /^(?:feat|fix)\/.+-([A-Za-z][A-Za-z0-9]{1,5})-(\d{1,10})(?:-\d{1,10})*$/;

const BATCH_SEGMENT_SHAPE =
  /^batch-([A-Za-z][A-Za-z0-9]{1,5})-(\d{1,10})((?:-(?:[A-Za-z][A-Za-z0-9]{1,5}-)?\d{1,10})*)$/i;
const BATCH_NEXT_KEY = /-(?:([A-Za-z][A-Za-z0-9]{1,5})-)?(\d{1,10})/g;

function batchReferences(segment: string): BranchReference[] {
  const hit = BATCH_SEGMENT_SHAPE.exec(segment);
  if (!hit?.[1]) return [];
  let prefix = hit[1].toUpperCase();
  const out: BranchReference[] = [];
  const first = Number(hit[2]);
  if (inRange(first)) out.push({ prefix, issSeq: first, from: 'lead' });
  for (const next of (hit[3] ?? '').matchAll(BATCH_NEXT_KEY)) {
    prefix = next[1]?.toUpperCase() ?? prefix;
    const issSeq = Number(next[2]);
    if (inRange(issSeq)) out.push({ prefix, issSeq, from: 'tail' });
  }
  return out;
}

export function branchIssueReferences(headRef: string): BranchReference[] {
  const ref = headRef.trim();
  const out: BranchReference[] = [];
  for (const segment of ref.split('/')) {
    const batch = batchReferences(segment);
    if (batch.length > 0) {
      out.push(...batch);
      continue;
    }
    const hit = SEGMENT_LEAD_SHAPE.exec(segment);
    const issSeq = Number(hit?.[2]);
    if (hit?.[1] && inRange(issSeq)) {
      out.push({ prefix: hit[1].toUpperCase(), issSeq, from: 'lead' });
    }
  }
  const tail = DELIVERY_BRANCH_SHAPE.exec(ref);
  const tailSeq = Number(tail?.[2]);
  if (tail?.[1] && inRange(tailSeq)) {
    out.push({ prefix: tail[1].toUpperCase(), issSeq: tailSeq, from: 'tail' });
  }
  return out;
}

export function readingOfLink(
  headRef: string,
  issSeq: number,
  linkedBy: ChangeRequestLinkKind,
): ChangeRequestReading {
  if (linkedBy === 'title') return 'title';
  if (linkedBy === 'description') return 'body';
  const refs = branchIssueReferences(headRef).filter((r) => r.issSeq === issSeq);
  return refs.length > 0 && refs.every((r) => r.from === 'tail') ? 'branch-tail' : 'branch-lead';
}

export async function changeRequestLinkReadings(
  args: {
    headRef: string;
    links: ReadonlyArray<{ issueId: string; linkedBy: ChangeRequestLinkKind }>;
  },
  dbi: IssueRefReader = defaultDb,
): Promise<
  Array<{ issueId: string; linkedBy: ChangeRequestLinkKind; namedBy: ChangeRequestReading }>
> {
  if (args.links.length === 0) return [];
  const rows = await dbi
    .select({ id: issues.id, issSeq: issues.issSeq })
    .from(issues)
    .where(
      inArray(
        issues.id,
        args.links.map((l) => l.issueId),
      ),
    );
  const seqOf = new Map(rows.map((r) => [r.id, r.issSeq]));
  return args.links.map((l) => ({
    ...l,
    namedBy: readingOfLink(args.headRef, seqOf.get(l.issueId) ?? Number.NaN, l.linkedBy),
  }));
}

const KEY = '([A-Za-z][A-Za-z0-9]{1,5})-(\\d{1,10})(?![A-Za-z0-9-])';
const BETWEEN_KEYS = '\\s*(?:,|&|\\band\\b)?\\s*';
const CLOSING_VERB =
  '\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|deliver(?:s|ed)?|implement(?:s|ed)?)\\b\\s*:?\\s*';

const LIST_OF_KEYS = new RegExp(`^${KEY}(?:${BETWEEN_KEYS}${KEY})*\\s*[.;]?$`, 'i');
const KEY_GLOBAL = new RegExp(KEY, 'gi');
const VERB_THEN_KEYS = new RegExp(`${CLOSING_VERB}(${KEY}(?:${BETWEEN_KEYS}${KEY})*)`, 'gi');
const LINE_LEAD = /^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,3}[.)])\s+)?(?:\[[ xX]\]\s+)?/;
const EMPHASIS = /[*_`]/g;

function keysIn(text: string): IssueReference[] {
  const out: IssueReference[] = [];
  for (const hit of text.matchAll(KEY_GLOBAL)) {
    const issSeq = Number(hit[2]);
    if (hit[1] && inRange(issSeq)) out.push({ prefix: hit[1].toUpperCase(), issSeq });
  }
  return out;
}

/** A key is delivered alone on its line or right after a closing verb; anywhere else it is prose. */
export function deliveredDescriptionReferences(description: string): IssueReference[] {
  const out: IssueReference[] = [];
  for (const raw of description.split(/\r?\n/)) {
    const line = raw.replace(EMPHASIS, '').replace(LINE_LEAD, '').trim();
    if (!line) continue;
    if (LIST_OF_KEYS.test(line)) {
      out.push(...keysIn(line));
      continue;
    }
    for (const hit of line.matchAll(VERB_THEN_KEYS)) out.push(...keysIn(hit[1] ?? ''));
  }
  return out;
}

const DRAFT_MARKERS =
  /^(?:\s*(?:\[\s*(?:draft|wip)\s*\]|\(\s*(?:draft|wip)\s*\)|(?:draft|wip)\s*(?::|\s-)))+\s*/i;

const PREFIX = '[A-Za-z][A-Za-z0-9]{1,5}';
const LIST_ITEM = `(?:${PREFIX}-)?\\d{1,10}`;
const RANGE_MARK = '(?:\\.\\.|\\u2013)';
/** A range wider than this is more likely a typo (`ISS-2..2100`) than a batch: it links nothing and is refused by name. */
export const TITLE_RANGE_MAX = 50;
const SLASHED_KEYS = `${PREFIX}-\\d{1,10}(?:${RANGE_MARK}${LIST_ITEM})?(?:\\/${LIST_ITEM}(?:${RANGE_MARK}${LIST_ITEM})?)*(?![A-Za-z0-9-])`;
const SLASHED_GLOBAL = new RegExp(
  `(${PREFIX})-(\\d{1,10})((?:${RANGE_MARK}${LIST_ITEM})?(?:\\/${LIST_ITEM}(?:${RANGE_MARK}${LIST_ITEM})?)*)(?![A-Za-z0-9-])`,
  'gi',
);
const LIST_PART = new RegExp(
  `(?:(${PREFIX})-)?(\\d{1,10})(?:${RANGE_MARK}(?:(${PREFIX})-)?(\\d{1,10}))?`,
  'gi',
);

const TITLE_LEAD_KEYS = new RegExp(
  `(?:^(?:\\s*batch\\b\\s*:?)?|[;,|([])\\s*(${SLASHED_KEYS}(?:${BETWEEN_KEYS}${SLASHED_KEYS})*)`,
  'gi',
);

function slashedKeysIn(text: string): { refs: IssueReference[]; refused: string[] } {
  const refs: IssueReference[] = [];
  const refused: string[] = [];
  for (const hit of text.matchAll(SLASHED_GLOBAL)) {
    let prefix = (hit[1] ?? '').toUpperCase();
    const parts = `${prefix}-${hit[2]}${hit[3] ?? ''}`;
    for (const part of parts.matchAll(LIST_PART)) {
      const from = Number(part[2]);
      prefix = (part[1] ?? prefix).toUpperCase();
      if (part[4] === undefined) {
        if (inRange(from)) refs.push({ prefix, issSeq: from });
        continue;
      }
      const to = Number(part[4]);
      const endPrefix = (part[3] ?? prefix).toUpperCase();
      const named = part[0].trim();
      if (endPrefix !== prefix) {
        refused.push(`${named} spans two prefixes`);
      } else if (to < from) {
        refused.push(`${named} runs backwards`);
      } else if (to - from + 1 > TITLE_RANGE_MAX) {
        refused.push(
          `${named} spans ${to - from + 1} keys, over the most one range links (${TITLE_RANGE_MAX})`,
        );
      } else if (inRange(from) && inRange(to)) {
        for (let n = from; n <= to; n++) refs.push({ prefix, issSeq: n });
      }
    }
  }
  return { refs, refused };
}

export function titleIssueReferences(title: string): IssueReference[] {
  return readTitle(title).refs;
}

export function titleRangeRefusals(title: string): string[] {
  return readTitle(title).refused;
}

function readTitle(title: string): { refs: IssueReference[]; refused: string[] } {
  const line = title.replace(EMPHASIS, '').trim().replace(DRAFT_MARKERS, '');
  const hits: Array<{ at: number; refs: IssueReference[] }> = [];
  const refused: string[] = [];
  for (const hit of line.matchAll(TITLE_LEAD_KEYS)) {
    const read = slashedKeysIn(hit[1] ?? '');
    hits.push({ at: hit.index ?? 0, refs: read.refs });
    refused.push(...read.refused);
  }
  for (const hit of line.matchAll(VERB_THEN_KEYS)) {
    hits.push({ at: hit.index ?? 0, refs: keysIn(hit[1] ?? '') });
  }
  return { refs: hits.sort((a, b) => a.at - b.at).flatMap((h) => h.refs), refused };
}

export const CHANGE_REQUEST_LINK_RULE =
  'A change request links the issues its branch, its title and its description name: a branch ' +
  'segment opening with the key (`fix/iss-n-…`, `iss-n-…`), a `feat/…-iss-n` or `fix/…-iss-n` branch ' +
  'ending with it, or a `batch-iss-n-m` branch listing every key; a title leading with the key or a ' +
  'list of keys (`ISS-n: …`, `[ISS-n] …`, `ISS-n, ISS-m …`, `Batch ISS-n/m: …`, where a bare number ' +
  'after a slash takes the prefix before it, or `Batch ISS-n..m: …`, a range that links every key ' +
  `from n to m, at most ${TITLE_RANGE_MAX} of them and none cut), after any ` +
  '`Draft:`, `[Draft]`, `WIP:` or `Draft -` ' +
  'marker, or naming it after a closing verb (`… (fixes ISS-n)`); or a description line ' +
  'holding only keys, or `Closes ISS-n`. A key elsewhere in a title or description is prose and ' +
  'links nothing.';

export function noIssueReason(args: {
  headRef: string;
  title: string | null;
  description: string | null;
  prefixes: readonly string[];
}): string {
  const read = [
    ...branchIssueReferences(args.headRef),
    ...titleIssueReferences(args.title ?? ''),
    ...deliveredDescriptionReferences(args.description ?? ''),
  ].map((r) => `${r.prefix}-${r.issSeq}`);
  const named = [...new Set(read)];
  const refused = titleRangeRefusals(args.title ?? '');
  const keys =
    named.length === 0
      ? 'no issue key in a delivery form'
      : `${named.join(', ')}, none an issue of this project (its prefixes: ${args.prefixes.join(', ')})`;
  return (
    `linked to no issue: branch \`${args.headRef}\`, title ${JSON.stringify(args.title ?? '')}, and ` +
    `${args.description?.trim() ? 'its description' : 'no description'} carry ${keys}. ` +
    (refused.length > 0 ? `Its title's range linked nothing: ${refused.join('; ')}. ` : '') +
    `${CHANGE_REQUEST_LINK_RULE} Edit the title or description and refresh it.`
  );
}

export interface ChangeRequestIssueLink {
  issueId: string;
  linkedBy: 'head-ref' | 'title' | 'description';
}

export async function changeRequestPrefixes(
  projectId: string,
  dbi: IssueRefReader = defaultDb,
): Promise<string[]> {
  const held = [LEGACY_ISSUE_PREFIX, ...(await heldIssuePrefixes(projectId, dbi))];
  return [...new Set(held.map((p) => p.toUpperCase()))];
}

/** The first place to name an issue is the one its link records; a key under a prefix the project does not hold links nothing. */
export async function resolveIssuesForChangeRequest(
  args: {
    projectId: string;
    headRef: string;
    title?: string | null;
    description?: string | null;
  },
  dbi: IssueRefReader = defaultDb,
): Promise<ChangeRequestIssueLink[]> {
  const held = new Set(await changeRequestPrefixes(args.projectId, dbi));
  const wanted = new Map<number, ChangeRequestIssueLink['linkedBy']>();
  const take = (refs: IssueReference[], linkedBy: ChangeRequestIssueLink['linkedBy']) => {
    for (const ref of refs) {
      if (held.has(ref.prefix) && !wanted.has(ref.issSeq)) wanted.set(ref.issSeq, linkedBy);
    }
  };
  take(branchIssueReferences(args.headRef), 'head-ref');
  take(titleIssueReferences(args.title ?? ''), 'title');
  take(deliveredDescriptionReferences(args.description ?? ''), 'description');
  if (wanted.size === 0) return [];
  const rows = await dbi
    .select({ id: issues.id, issSeq: issues.issSeq })
    .from(issues)
    .where(and(eq(issues.projectId, args.projectId), inArray(issues.issSeq, [...wanted.keys()])));
  const idOf = new Map(rows.map((r) => [r.issSeq, r.id]));
  return [...wanted].flatMap(([issSeq, linkedBy]) => {
    const issueId = idOf.get(issSeq);
    return issueId ? [{ issueId, linkedBy }] : [];
  });
}

export async function explainNoIssue(
  args: { projectId: string; headRef: string; title: string | null; description: string | null },
  dbi: IssueRefReader = defaultDb,
): Promise<string> {
  const named = await resolveIssuesForChangeRequest(args, dbi);
  if (named.length > 0) {
    return `linked to no issue: the ${named.length} issue(s) it names were each unlinked from it by a person, and stay off it until relinked`;
  }
  return noIssueReason({ ...args, prefixes: await changeRequestPrefixes(args.projectId, dbi) });
}

/** Null is an ordinary answer: a branch naming no issue (a dependabot bump) is still a pull request the projection holds. */
export async function resolveIssueForHeadRef(
  args: { projectId: string; headRef: string },
  dbi: IssueRefReader = defaultDb,
): Promise<string | null> {
  const [first] = await resolveIssuesForChangeRequest(
    { ...args, title: null, description: null },
    dbi,
  );
  return first?.issueId ?? null;
}
