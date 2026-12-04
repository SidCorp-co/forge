// What the room agent settled before is handed back to it by relevance at the turn that opens a case
// (ISS-1485, REQ-107 BC-5; ISS-1535 part C, reuse before reasoning), as a note in the turn like the
// dated reads (`dated-reads.ts`), never in the always-on brief, whose size is held. Three stores answer:
// the summaries a room agent wrote with support.keep (slug `case-<topic>`), the channel's common issues
// (support.common_issue) and the owner's agreed precedents (`precedent-*` rules). The find door ranks
// the knowledge; the few that rank are handed in, cut to a stated size. A summary is offered as an
// answer only once a person confirmed it or a live read showed it (`isReusableSummary`); one that was
// not is handed as a lead to read again. Each reusable record handed over is counted (`case-reuse.ts`).
// Core only hands over and counts: the agent reads them against the person's words and answers or asks,
// and nothing here answers for it, blocks a reply or writes.

import {
  isReusableSummary,
  SUPPORT_KEPT_NOTE_MAX_CHARS,
  SUPPORT_KEPT_NOTE_MAX_ENTRIES,
  SUPPORT_KEPT_PREFIX,
} from '@forge/contracts/support-keep';
import { SUPPORT_PRECEDENT_PREFIX } from '@forge/contracts/support-master-tell';
import { scrubLogText } from '@forge/observability';
import { findRecords } from '../knowledge/index.js';
import { logger } from '../lib/logger.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import { matchCommonIssues, type ReuseOffer, recordCaseReuse } from './case-reuse.js';
import { channelOfRoom } from './channel.js';
import { commonIssuesOf } from './channel-store.js';
import { titleWords } from './room-read-words.js';
import type { RoomRow } from './store.js';

/** How far into a turn's messages the relevance read goes, and how many records it ranks. */
const QUERY_CHARS = 1000;
const RANKED = 16;
/** One summary's share of the note, so a long one never crowds out the next. */
const ENTRY_CHARS = 600;

type Finder = typeof findRecords;

/** A channel's common issues as the note reads them: the question and its one answer. */
type CommonReader = (
  room: Pick<RoomRow, 'projectId' | 'rid'>,
) => Promise<{ question: string; answer: string }[]>;

const commonOf: CommonReader = async (room) =>
  commonIssuesOf((await channelOfRoom(room as RoomRow)).id);

/** What the note's three groups may hold: the cases, the common questions and the precedents. */
const COMMON_MAX = 2;
const PRECEDENT_MAX = 2;

const LEAD =
  'What was settled before in this project, handed to you first: reuse before reasoning. Where one covers this case under its scope, answer from it in your own words, and say so only that way; reason anew only where none does. Where a case lies outside its scope or the world changed, read again or ask, then keep the corrected summary under the same topic (support.keep). The ones below are your own earlier facts with their scope, never the owner’s decision, except the precedents the owner agreed, which you apply.';
const LEAD_UNCONFIRMED =
  'Unconfirmed leads (no person confirmed the result and no live read showed it): never the answer; read again, and keep it with confirmedBy once it holds.';

type Room = Pick<RoomRow, 'projectId' | 'principalUserId'> & Partial<Pick<RoomRow, 'id' | 'rid'>>;

/** The note for a turn whose messages say `text`, or null where nothing settled bears on it. */
export async function keptCasesNote(
  room: Room,
  text: string,
  find: Finder = findRecords,
  deps: { common?: CommonReader; count?: typeof recordCaseReuse } = {},
): Promise<string | null> {
  const query = text.trim().slice(0, QUERY_CHARS);
  if (!query) return null;
  let records: Awaited<ReturnType<Finder>>;
  try {
    records = await find({
      projectId: room.projectId,
      reader: { userId: room.principalUserId, fence: [room.projectId] },
      query,
      types: ['knowledge', 'rule'],
      limit: RANKED,
      askedBy: 'agent',
    });
  } catch (err) {
    // the turn goes on without the note: a read that failed hands nothing, and is logged, never silent
    logger.warn({ err, projectId: room.projectId }, 'support: the kept-case read failed');
    records = [];
  }
  const cases = records.filter((r) => r.key?.startsWith(SUPPORT_KEPT_PREFIX));
  const settled = cases.filter((r) => isReusableSummary(r.text));
  const leads = cases.filter((r) => !isReusableSummary(r.text));
  const kept = [...settled, ...leads].slice(0, SUPPORT_KEPT_NOTE_MAX_ENTRIES);
  const precedents = records
    .filter((r) => r.key?.startsWith(SUPPORT_PRECEDENT_PREFIX))
    .slice(0, PRECEDENT_MAX);
  let common: { question: string; answer: string }[] = [];
  if (room.rid) {
    try {
      common = matchCommonIssues(
        await (deps.common ?? commonOf)(room as Pick<RoomRow, 'projectId' | 'rid'>),
        query,
        COMMON_MAX,
      );
    } catch (err) {
      logger.warn({ err, projectId: room.projectId }, 'support: the common-issue read failed');
    }
  }
  const body = (t: string, source: string) =>
    markUntrusted(scrubLogText(t, []).slice(0, ENTRY_CHARS), { source });
  const caseLine = (r: (typeof kept)[number]) =>
    `- ${titleWords(r.title, 'knowledge')} (${r.key}): ${body(r.text, 'kept case summary')}`;
  const sections: { lines: string[]; offers: ReuseOffer[] }[] = [
    {
      lines: kept.filter((r) => isReusableSummary(r.text)).map(caseLine),
      offers: kept
        .filter((r) => isReusableSummary(r.text))
        .map((r) => ({ record: r.key ?? r.ref, source: 'case' as const })),
    },
    {
      lines: common.map(
        (i) =>
          `- Asked before: ${body(i.question, 'common issue')} Answer: ${body(i.answer, 'common issue')}`,
      ),
      offers: common.map((i) => ({ record: i.question, source: 'common_issue' as const })),
    },
    {
      lines: precedents.map(
        (r) => `- Precedent the owner agreed (${r.key}): ${body(r.text, 'precedent')}`,
      ),
      offers: precedents.map((r) => ({ record: r.key ?? r.ref, source: 'precedent' as const })),
    },
  ];
  const lines: string[] = [];
  const handed: ReuseOffer[] = [];
  let size = LEAD.length;
  const take = (line: string): boolean => {
    if (size + line.length > SUPPORT_KEPT_NOTE_MAX_CHARS) return false;
    lines.push(line);
    size += line.length;
    return true;
  };
  for (const section of sections) {
    section.lines.every((line, n) => {
      const ok = take(line);
      if (ok) handed.push(section.offers[n] as ReuseOffer);
      return ok;
    });
  }
  const unconfirmed = kept.filter((r) => !isReusableSummary(r.text));
  if (unconfirmed.length > 0 && size + LEAD_UNCONFIRMED.length < SUPPORT_KEPT_NOTE_MAX_CHARS) {
    size += LEAD_UNCONFIRMED.length;
    lines.push(LEAD_UNCONFIRMED);
    for (const r of unconfirmed) if (!take(caseLine(r))) break;
  }
  if (lines.length === 0) return null;
  if (room.id && handed.length > 0) {
    await (deps.count ?? recordCaseReuse)({ id: room.id, projectId: room.projectId }, handed);
  }
  return `${LEAD}\n${lines.join('\n')}`;
}
