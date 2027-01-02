// A long quoted utterance of a person in a record write is a finding (ISS-1541, REQ-117 BC-5,
// REQ-113: no verbatim quotes of a person in records). A requirement criterion, a knowledge entry or a
// memory holds LOGIC: what is wanted, the rule, the fact. When a write carries what a person said
// word for word, the input was kept in place of the logic it states, and the writer is owed a rewrite.
// Observe, then warn: the daily run (`reply-bars-daily.ts`) records the finding by its rule and the
// records, and logs it; no write is refused or held, and a repeat sends no issue back (the quote bar
// is `observeOnly`). Counts and record keys only: the finding never carries the quote.

import { MEMORY_MIRROR_SOURCES } from '@forge/contracts/memory';
import { and, eq, gte, isNull, lt, notInArray, sql } from 'drizzle-orm';
import { clearForgeDebt, openForgeDebts, recordForgeDebt } from '../cleanup/index.js';
import { db } from '../db/client.js';
import { knowledgeEntries } from '../db/schema-knowledge.js';
import { memories } from '../db/schema-memory.js';
import {
  requirementCriteria,
  requirementRevisions,
  requirements,
} from '../db/schema-requirements.js';
import { issueDisplayIds } from '../issues/index.js';
import { readFastDelivery } from '../project-config/index.js';

/**
 * A quoted span is LONG past this many words: a term's name or a rule's key phrase runs a few; twenty
 * is a whole sentence, which is what a person says and a record states in its own words.
 */
export const LONG_QUOTE_WORDS = 20;
/** The rule a long quote is named under, and the room the daily rows file records under. */
export const QUOTE_RULE = 'quoted_utterance';
export const RECORDS_ROOM = 'records';
/** How many record keys a finding names before it counts the rest. */
const NAMED = 5;

const words = (s: string): number => s.split(/\s+/).filter(Boolean).length;

const QUOTED_LINE = /^\s*>/;
const SIGNED = /^\s*(?:>+\s*)?(?:[—–]|--|~)\s*\S/;
const SAID_EN = 'said|wrote|asked|says|writes|asks|replied|answered|commented|posted';
const [SAID_VI, ROLE_VI_WORDS, KIN_WORDS, ARTICLE_VI, LABELS_VI] =
  'nói|viết|hỏi|bảo|nhắn|trả lời|yêu cầu|góp ý|phản hồi|chia sẻ|đề xuất|kể;khách chủ;anh chị em cô chú bác bạn ông bà;một các những;vấn đề|lưu ý|kết quả|nguyên nhân|bối cảnh|mục tiêu|ví dụ|tóm tắt|ghi chú|lý do|yêu cầu' // i18n-allow: the Vietnamese words the bar reads
    .split(';') as [string, string, string, string, string];
const HANDED = new RegExp(`(?:^|[\\s,])(?:${SAID_EN}|${SAID_VI})(?=[\\s:,]).{0,60}:\\s*$`, 'iu');
const SPEAKER = /^\s*(?:>+\s*)?([^:\n]{1,60}):(?:\s|$)/u;
const set = (w: string): Set<string> => new Set(w.split(' '));
const ROLE = set(
  'owner user customer member admin operator decider lead manager pm ba client person',
);
const ROLE_VI = set(ROLE_VI_WORDS);
const KIN = set(KIN_WORDS);
const ARTICLE = set(`a an the this that ${ARTICLE_VI}`);
const LABEL = set(
  'problem note outcome context why what how symptom evidence cause fix goal summary expected actual ' +
    'observed rule question answer finding result example scope impact background update decision ' +
    'reason warning tip important step steps hint criteria criterion plan todo',
);
const LABEL_VI = new RegExp(`^(?:${LABELS_VI})(?=\\s|$)`, 'iu');
const isRole = (w: string): boolean => ROLE.has(w) || ROLE_VI.has(w);

function namesSpeaker(line: string): boolean {
  const who =
    (SPEAKER.exec(line)?.[1] ?? '')
      .replace(/\([^)]*\)/g, ' ')
      .split(',')[0]
      ?.trim() ?? '';
  const ws = who.split(/\s+/).filter(Boolean);
  const first = ws[0]?.toLowerCase() ?? '';
  if (ws.length === 0 || ws.length > 3 || LABEL_VI.test(who)) return false;
  if (ws.some((w) => LABEL.has(w.toLowerCase()))) return false;
  if (ARTICLE.has(first)) return isRole(ws[1]?.toLowerCase() ?? '');
  return /^[\p{Lu}@]/u.test(ws[0] ?? '') || KIN.has(first) || isRole(first);
}

function nearestText(lines: readonly string[], from: number, step: 1 | -1): string {
  for (let j = from; j >= 0 && j < lines.length; j += step) {
    if ((lines[j] ?? '').trim()) return lines[j] ?? '';
  }
  return '';
}

// Whether `text` carries a span in double quotes (straight, curly or guillemets), or a markdown
// blockquote naming who spoke (ISS-2286), of more than `LONG_QUOTE_WORDS` words. Code is no quote.
export function hasLongQuote(text: string): boolean {
  const plain = text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  for (const m of plain.matchAll(/"([^"]+)"|“([^”]+)”|«([^»]+)»/g)) {
    if (words(m[1] ?? m[2] ?? m[3] ?? '') > LONG_QUOTE_WORDS) return true;
  }
  const lines = plain.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!QUOTED_LINE.test(lines[i] ?? '')) continue;
    let end = i;
    while (QUOTED_LINE.test(lines[end + 1] ?? '')) end++;
    const run = lines.slice(i, end + 1);
    const said = run.reduce((n, l) => n + words(l.replace(/^\s*>+/, '')), 0);
    const before = nearestText(lines, i - 1, -1);
    const handed =
      !QUOTED_LINE.test(before) &&
      (HANDED.test(before) || (/:\s*$/.test(before) && namesSpeaker(before)));
    const ofPerson =
      handed ||
      SIGNED.test(nearestText(lines, end + 1, 1)) ||
      run.some((l) => SIGNED.test(l) || namesSpeaker(l));
    if (said > LONG_QUOTE_WORDS && ofPerson) return true;
    i = end;
  }
  return false;
}

/** One record write holding a long quote: what it is, and who wrote it where the record says. */
export interface QuotedRecord {
  ref: string;
  writer: string | null;
  fix?: string;
}

/** The record writes of `projectId` in `[since, until)` that carry a long quote. */
export async function readQuotedRecords(
  projectId: string,
  since: Date,
  until: Date,
): Promise<QuotedRecord[]> {
  const out: QuotedRecord[] = [];
  const criteria = await db
    .select({
      seq: requirements.reqSeq,
      code: requirementCriteria.code,
      body: requirementCriteria.body,
      author: requirementRevisions.authorId,
    })
    .from(requirementCriteria)
    .innerJoin(requirements, eq(requirements.id, requirementCriteria.requirementId))
    .leftJoin(
      requirementRevisions,
      and(
        eq(requirementRevisions.requirementId, requirementCriteria.requirementId),
        eq(requirementRevisions.revision, requirementCriteria.sinceRevision),
      ),
    )
    .where(
      and(
        eq(requirements.projectId, projectId),
        gte(requirementCriteria.createdAt, since),
        lt(requirementCriteria.createdAt, until),
      ),
    );
  for (const c of criteria) {
    if (hasLongQuote(c.body)) {
      out.push({ ref: `REQ-${c.seq} ${c.code}`, writer: c.author ? `author ${c.author}` : null });
    }
  }
  const entries = await db
    .select({
      slug: knowledgeEntries.slug,
      body: knowledgeEntries.body,
      by: knowledgeEntries.authoredBy,
    })
    .from(knowledgeEntries)
    .where(
      and(
        eq(knowledgeEntries.projectId, projectId),
        isNull(knowledgeEntries.archivedAt),
        gte(knowledgeEntries.updatedAt, since),
        lt(knowledgeEntries.updatedAt, until),
      ),
    );
  for (const e of entries) {
    if (!hasLongQuote(e.body)) continue;
    const fix = `PUT /api/projects/${projectId}/knowledge/${e.slug}`;
    out.push({ ref: `knowledge ${e.slug}`, writer: e.by, fix });
  }
  const notes = await db
    .select({
      id: memories.id,
      source: memories.source,
      ref: memories.sourceRef,
      text: memories.textContent,
    })
    .from(memories)
    .where(
      and(
        eq(memories.projectId, projectId),
        isNull(memories.archivedAt),
        notInArray(memories.source, [...MEMORY_MIRROR_SOURCES]),
        gte(memories.updatedAt, since),
        lt(memories.updatedAt, until),
      ),
    );
  for (const n of notes) {
    if (!hasLongQuote(n.text)) continue;
    const fix = `POST /api/memory/${n.id}/correct?projectId=${projectId} { text, reason }`;
    out.push({ ref: `memory ${n.source}:${n.ref}`, writer: null, fix });
  }
  return out;
}

/** The finding for a day's quoted records, or null where none carries one. */
export function quoteFinding(
  records: readonly QuotedRecord[],
): { room: string; rule: typeof QUOTE_RULE; detail: string } | null {
  if (records.length === 0) return null;
  const named = records
    .slice(0, NAMED)
    .map((r) => (r.writer ? `${r.ref} (${r.writer})` : r.ref))
    .join(', ');
  const more = records.length > NAMED ? ` and ${records.length - NAMED} more` : '';
  return {
    room: RECORDS_ROOM,
    rule: QUOTE_RULE,
    detail: `${records.length} record write(s) carry a quoted span over ${LONG_QUOTE_WORDS} words, the bar is none; each is owed a rewrite as logic in the writer's own words: ${named}${more}`,
  };
}

/** The owed rewrite as the debt's detail: facts, never the quote; the writer or the Audit decides. */
export const quoteOwedDetail = (r: QuotedRecord): string =>
  `${r.ref}${r.writer ? ` (${r.writer})` : ''} carries a quoted span over ${LONG_QUOTE_WORDS} words of a person. A record holds the logic: rewrite it in your own words (what is wanted, the rule, the fact), keeping only a short term or who named it${r.fix ? `, in place: ${r.fix}` : ''}. It blocks nothing.`;

/**
 * Hands each quoted record's owed rewrite to the place the Audit reads (ISS-1541, REQ-117 BC-5): one
 * open debt per record, named by the rule and the record, kept once while it stands open. A project
 * that turned fast delivery off takes no debt, so nothing is written there. Returns how many were
 * recorded now.
 */
export async function handQuotesOwed(
  projectId: string,
  records: readonly QuotedRecord[],
): Promise<number> {
  if (records.length === 0 || !(await readFastDelivery(projectId))) return 0;
  let handed = 0;
  for (const r of records) {
    const written = await recordForgeDebt({
      projectId,
      item: {
        kind: 'debt',
        check: QUOTE_RULE,
        where: r.ref,
        detail: quoteOwedDetail(r),
        impact: {
          type: 'data',
          rating: 'low',
          reason: 'a record states what a person said, not the logic it carries; it blocks nothing',
        },
      },
    });
    if (written) handed += 1;
  }
  return handed;
}

const MEMORY_REF = /^memory ([a-z_]+):(.+)$/;
const KNOWLEDGE_REF = /^knowledge (.+)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function textNow(projectId: string, where: string): Promise<string | null | undefined> {
  const m = MEMORY_REF.exec(where);
  if (m) {
    const [row] = await db
      .select({ text: memories.textContent })
      .from(memories)
      .where(
        and(
          eq(memories.projectId, projectId),
          sql`${memories.source} = ${m[1] ?? ''}`,
          eq(memories.sourceRef, m[2] ?? ''),
          isNull(memories.archivedAt),
        ),
      )
      .limit(1);
    return row?.text ?? null;
  }
  const k = KNOWLEDGE_REF.exec(where);
  if (!k) return undefined;
  const [row] = await db
    .select({ body: knowledgeEntries.body })
    .from(knowledgeEntries)
    .where(
      and(
        eq(knowledgeEntries.projectId, projectId),
        eq(knowledgeEntries.slug, k[1] ?? ''),
        isNull(knowledgeEntries.archivedAt),
      ),
    )
    .limit(1);
  return row?.body ?? null;
}

function copyHow(where: string, record: string, quoted: boolean): string {
  const still = quoted
    ? `Where its quote is a person's words rather than evidence, edit ${record}; its copy follows, so nothing is retired or reposted.`
    : 'It carries no long quote now.';
  return `${where} is Forge's copy of ${record}: history, not a curated record, so no rewrite is owed on it (ISS-2290). ${still}`;
}

// ISS-2290: a copy of an issue, comment or job is history, never read; its old debts leave with why.
export async function settleQuoteDebts(): Promise<number> {
  const debts = await openForgeDebts(QUOTE_RULE);
  const issueIds = debts.flatMap((d) => {
    const m = MEMORY_REF.exec(d.where);
    return m?.[1] === 'issue' && UUID.test(m[2] ?? '') ? [m[2] as string] : [];
  });
  const keys = issueIds.length
    ? await issueDisplayIds([...new Set(issueIds)])
    : new Map<string, string>();
  let settled = 0;
  for (const d of debts) {
    const text = await textNow(d.projectId, d.where);
    if (text === undefined) continue;
    const quoted = text !== null && hasLongQuote(text);
    const m = MEMORY_REF.exec(d.where);
    const source = m?.[1] ?? '';
    let how: string | null = null;
    if ((MEMORY_MIRROR_SOURCES as readonly string[]).includes(source)) {
      const key = source === 'issue' ? keys.get(m?.[2] ?? '') : undefined;
      how = copyHow(d.where, key ?? `the ${source} itself`, quoted);
    } else if (!quoted) {
      how = `${d.where} carries no long quote of a person now (rewritten or retired): the rewrite is met.`;
    }
    if (how && (await clearForgeDebt(d.id, how))) settled += 1;
  }
  return settled;
}
