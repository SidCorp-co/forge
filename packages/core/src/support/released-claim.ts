// ISS-2088: a "released" claim is read for what its clause names, else the text, else the newest waiting landing.

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues, pipelineRuns } from '../db/schema.js';
import { heldIssuePrefixes, issueDisplayIds, waitingForReleaseSql } from '../issues/index.js';
import { ISS_SEQ_MAX } from '../lib/issue-ref.js';
import { environmentsOf, productionOf, readProjectDocument } from '../project-config/index.js';
import { issueRefPattern } from '../projects/index.js';
import {
  commitPlacedOnLanding,
  issueIdsOf,
  landedBuildsOf,
  type Reading,
  residueReleasesOf,
  servedCarries,
  servedProductionCommit,
} from '../release-batch/index.js';
import { LIVE_CLAIM_RE } from './live-claims.js';
import { assertedClauses } from './not-checked.js';
import { no, type Outcome } from './outcome.js';
import { asksIn, optionLinesIn, wordsOnly } from './reply-shape.js';
import { folded, SOURCE_ACT_RE, sourceActAsserted } from './source-act-claim.js';

const RELEASED_RE = /\breleased\b/i;
const SHIPPED_RE =
  /(?<!\b(?:orders?|tickets?|parcels?|packages?|items?|goods|đơn(?:\s+hàng)?)\s+(?:\S+\s+)?(?:has\s+|have\s+|was\s+|were\s+|been\s+)?)\bshipped\b(?!\s+to\s+(?:the\s+)?(?:customers?|clients?|buyers?|you)\b)/iu; // i18n-allow: the Vietnamese "order" whose shipping is no release
const WENT_OUT_RE =
  /\b(?:went|gone|goes)\s+out\b(?=[^.;!?\n]*\b(?:releases?|deploy(?:ment)?|production|prod|build|version|v?\d+\.\d+\.\d+)\b)/i;
const PUSH = '(?:push(?:es|ed|ing)?|merg(?:e|es|ed|ing)|landings?|commits?)(?:\\s+to\\s+\\S+)?';
const RELEASES_ITSELF_RE = new RegExp(
  [
    `\\b${PUSH}\\s+(?:auto(?:matically)?\\s+)?(?:releases|deploys|ships)\\b`,
    `\\b${PUSH}\\s+(?:goes|go|went)\\s+(?:straight\\s+|directly\\s+|right\\s+)?(?:in)?to\\s+prod(?:uction)?\\b`,
    '\\b(?:releases|deploys|ships|released|deployed)\\s+(?:it\\s+|them\\s+)?(?:automatically|on\\s+(?:every\\s+)?(?:push|merge))\\b',
    '\\bauto(?:matically)?[-\\s]?(?:released|deployed|shipped)\\b',
  ].join('|'),
  'i',
);
const NOT_SO =
  /\b(?:not|never|will|would|should|must|until|once|if|whether|when|before|nothing|none|to\s+be)\b|n['’]t\b|\bgo(?:ing)?\s+live\b|(?<![\p{L}])(?:chưa|không|sẽ|nếu|khi|chờ)(?![\p{L}])/iu; // i18n-allow: the Vietnamese words of a state that is not so yet
// biome-ignore format: the Vietnamese words stay on the one line the language directive covers
const VI = { expected: 'dự\\s+kiến|đang\\s+(?:được\\s+)?(?:triển\\s+khai|phát\\s+hành|deploy|release|lên)', agree: 'duyệt|chốt|đồng\\s+ý|xác\\s+nhận', finished: 'xong|là', after: 'sau\\s+khi', done: 'đã|rồi', permit: 'cho\\s+phép', tag: '(?:không|chưa)(?:\\s+(?:ạ|anh|chị))?', self: '(?:tự(?:\\s+động)?|tu\\s+dong)\\s+(?:release|deploy|phát\\s+hành|triển\\s+khai)' }; // i18n-allow: the Vietnamese words of a state expected, approved or done, and of a yes/no question
const EXPECTED = new RegExp(
  `\\b(?:expected|planned|planning|after\\s+(?:approval|you\\s+approve)|(?:is|are|currently|now|still)\\s+being)\\b|(?<![\\p{L}])(?:${VI.expected})(?![\\p{L}])`,
  'iu',
);
const SELF_VI = new RegExp(`(?<![\\p{L}])(?:${VI.self})(?![\\p{L}])`, 'iu');
const RELEASED_FORMS = [
  LIVE_CLAIM_RE,
  RELEASED_RE,
  SHIPPED_RE,
  WENT_OUT_RE,
  RELEASES_ITSELF_RE,
  SELF_VI,
];
const ON_APPROVAL = new RegExp(
  `(?<![\\p{L}])(?:(?:${VI.agree}|ok)\\s+(?:${VI.finished})|${VI.after}\\s+(?:\\S+\\s+)?(?:${VI.agree}))(?![\\p{L}])(?![\\s\\S]*(?<![\\p{L}])(?:${VI.done})(?![\\p{L}]))`,
  'iu',
);
const DONE = new RegExp(
  `(?<![\\p{L}])(?:${VI.done}|already|is|was|are|were|has|have)(?![\\p{L}])`,
  'iu',
);
const APPROVAL = new RegExp(
  `\\b(?:approv\\w*|sign\\s+off|go[-\\s]ahead)\\b|(?<![\\p{L}])(?:${VI.agree}|${VI.permit})(?![\\p{L}])`,
  'iu',
);
const ASK_TAG = new RegExp(`(?<![\\p{L}])(?:${VI.tag})\\s*$`, 'iu');
const PRODUCTION = /\bprod(?:uction)?\b/i;
const AFTER = /\bafter\b|(?<![\p{L}])sau(?![\p{L}])/iu;
const JOINED = /[,;]\s*(?:and|but)\s+|;\s*/i;
const VERSION = /(?<![\w.])v?(\d+\.\d+\.\d+(?:-[\w.]+)?)(?![\w])/g;
const short = (sha: string) => sha.slice(0, 12);

function withoutChoiceOutcomes(text: string): string {
  if (!asksIn(text)) return text;
  const options = new Set(optionLinesIn(text));
  if (options.size < 2) return text;
  return text
    .split('\n')
    .filter((l) => !options.has(l) || DONE.test(l))
    .join('\n');
}

const approvalAsked = ({ clause, end, asked }: { clause: string; end: number; asked: boolean }) =>
  (asked || ASK_TAG.test(clause)) && APPROVAL.test(clause.slice(0, end)) && !DONE.test(clause);

export function releasedClaimsIn(text: string, elsewhere: readonly string[] = []): string[] {
  const other = new Set(['staging', ...elsewhere].map((n) => n.toLowerCase()));
  const said = withoutChoiceOutcomes(wordsOnly(text));
  const sourceActs = assertedClauses(folded(said), [SOURCE_ACT_RE])
    .map((c) => ({ ...c, clause: said.slice(c.start, c.start + c.clause.length) }))
    .filter((c) => sourceActAsserted(c.clause));
  const byStart = new Map(
    [...assertedClauses(said, RELEASED_FORMS), ...sourceActs].map((c) => [c.start, c]),
  );
  return [...byStart.values()]
    .sort((a, b) => a.start - b.start)
    .filter((found) => {
      const { clause, end } = found;
      if (approvalAsked(found)) return false;
      const upTo = clause.slice(0, end).split(JOINED).at(-1) ?? '';
      if (NOT_SO.test(upTo) || EXPECTED.test(upTo) || ON_APPROVAL.test(upTo)) return false;
      if (AFTER.test(clause) && !DONE.test(clause)) return false;
      const words = clause.toLowerCase().split(/[^\p{L}\p{N}_-]+/u);
      return PRODUCTION.test(clause) || !words.some((w) => other.has(w));
    })
    .map((c) => c.clause.trim());
}

async function namedIn(projectId: string, said: string, keys: RegExp): Promise<string[]> {
  const seqs = [...said.matchAll(keys)].map((m) => Number(m[1])).filter((n) => n <= ISS_SEQ_MAX);
  const versions = [...said.matchAll(VERSION)].map((m) => m[1] as string);
  const byKey = seqs.length
    ? await db
        .select({ id: issues.id })
        .from(issues)
        .where(and(eq(issues.projectId, projectId), inArray(issues.issSeq, seqs)))
    : [];
  const runs = versions.length
    ? await db
        .select({ metadata: pipelineRuns.metadata })
        .from(pipelineRuns)
        .where(
          and(
            eq(pipelineRuns.projectId, projectId),
            inArray(pipelineRuns.releaseVersion, versions),
            sql`${pipelineRuns.metadata} ->> 'source' = 'release-batch'`,
          ),
        )
    : [];
  const carried = runs.flatMap((r) => issueIdsOf((r.metadata ?? {}) as Record<string, unknown>));
  return [...new Set([...byKey.map((r) => r.id), ...carried])];
}

async function served(projectId: string, landing: string, commit: string) {
  const host = await servedCarries(projectId, landing, commit);
  if (host.ok) return host;
  const placed = await commitPlacedOnLanding(projectId, landing, commit);
  if ('unread' in placed) return { ok: false as const, why: placed.unread };
  return { ok: true as const, value: placed.placed && placed.how !== 'carried' };
}

async function unshippedOf(ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: issues.id })
    .from(issues)
    .where(
      and(
        inArray(issues.id, [...ids]),
        sql`(${issues.mergedAt} IS NULL OR ${waitingForReleaseSql(sql`${issues}`)})`,
      ),
    );
  return new Set(rows.map((r) => r.id));
}

async function newestWaiting(projectId: string): Promise<string[]> {
  const rows = await db
    .select({ id: issues.id })
    .from(issues)
    .where(
      and(
        eq(issues.projectId, projectId),
        sql`${issues.mergedAt} IS NOT NULL`,
        waitingForReleaseSql(sql`${issues}`),
      ),
    )
    .orderBy(sql`${issues.mergedAt} DESC`, asc(issues.id))
    .limit(1);
  return rows.map((r) => r.id);
}

function residueClause(projectId: string, id: string, version: string | undefined): string {
  if (!version) return '';
  return ` (release ${version} shipped it on its roster and could not close it: record it there with POST /api/projects/${projectId}/release-records { issueIds: ["${id}"], version: "${version}", account }, or close it once its criteria are met)`;
}

async function whyNot(
  projectId: string,
  id: string,
  key: string,
  landing: { sha: string } | { sha: null; why: string } | undefined,
  production: Reading<string>,
  unshipped: ReadonlySet<string>,
  residue: ReadonlyMap<string, { version: string }>,
): Promise<string | null> {
  const owed = residueClause(projectId, id, residue.get(id)?.version);
  if (!landing || landing.sha === null) {
    return unshipped.has(id)
      ? `${key} names no landing production could serve (${landing && 'why' in landing ? landing.why : 'not found'})${owed}`
      : null;
  }
  const holds = production.ok ? await served(projectId, landing.sha, production.value) : production;
  if (holds.ok && holds.value) return null;
  if (holds.ok && production.ok) {
    return `production serves ${short(production.value)}, which does not hold ${key}'s landing ${short(landing.sha)}`;
  }
  if (!unshipped.has(id)) return null;
  return `${key} landed at ${short(landing.sha)}, no shipped release holds it, and what production serves could not be read against it: ${holds.ok ? 'no answer' : holds.why}${owed}`;
}

export const postClaimRefusal = (
  projectId: string,
  post: { text: string; report?: string | undefined },
  nothing = 'Nothing was posted.',
) =>
  releasedClaimRefusal(projectId, {
    text: post.text,
    path: '/text',
    report: post.report,
    nothing,
  });

export async function releasedClaimRefusal(
  projectId: string,
  given: { text: string; path: '/text' | '/facts'; report?: string | undefined; nothing: string },
): Promise<Outcome<never> | null> {
  const { text, path, nothing } = given;
  if (releasedClaimsIn(text).length === 0) return null;
  const document = (await readProjectDocument(projectId))?.document;
  if (!document || !productionOf(document)) return null;
  const elsewhere = environmentsOf(document)
    .filter((e) => e.declaration.tier !== 'production')
    .map((e) => e.name);
  const claims = releasedClaimsIn(text, elsewhere);
  if (claims.length === 0) return null;

  const keys = issueRefPattern(await heldIssuePrefixes(projectId));
  const own = await namedIn(projectId, claims.join('\n'), keys);
  const named = own.length ? own : await namedIn(projectId, `${text}\n${given.report ?? ''}`, keys);
  const about = named.length > 0 ? named : await newestWaiting(projectId);
  if (about.length === 0) return null;

  const [builds, labels, unshipped, production] = await Promise.all([
    landedBuildsOf(about),
    issueDisplayIds(about),
    unshippedOf(about),
    servedProductionCommit(projectId),
  ]);
  const residue = await residueReleasesOf(projectId, [...unshipped]);
  const reasons = await Promise.all(
    about.map((id) =>
      whyNot(
        projectId,
        id,
        labels.get(id) ?? id,
        builds.get(id.toLowerCase()),
        production,
        unshipped,
        residue,
      ),
    ),
  );
  const unmet = reasons.filter((r): r is string => r !== null);
  if (unmet.length === 0) return null;
  const said = named.length
    ? 'Say it landed and waits for its release; the issue names whom it waits on.'
    : 'Landed work still waits for its release here, so name the issue or the release version the words are about, or say what waits.';
  return no(
    'SUPPORT_RELEASED_NOT_SERVED',
    path,
    `"${claims[0]}" says it is released, and it is not: ${unmet.join('; ')}. ${said} ${nothing}`,
  );
}
