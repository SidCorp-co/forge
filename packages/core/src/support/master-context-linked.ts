// What support threads are linked to (ISS-1885), each read once for every thread asked (ISS-2304).

import { feedbackKey } from '@forge/contracts/feedback';
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import { devItemsOfBetaKeys } from '../beta-port/index.js';
import { db } from '../db/client.js';
import { memoizedRead } from '../db/read-memo.js';
import { feedback, feedbackAttachments, feedbackRouteIssues } from '../db/schema-feedback.js';
import { issueAttachments, issues } from '../db/schema-issues.js';
import { projects } from '../db/schema-projects.js';
import { supportFeedbackLinks } from '../db/schema-support.js';
import { issueKeysAndTitles } from '../issues/index.js';
import type { LinkedItem } from './master-context-thread.js';
import {
  candidatesOfChatRoom,
  type KeyCandidate,
  projectOfKey,
  threadProjectOf,
} from './master-voice-reach.js';
import { type RoomRow, roomsOnRid } from './store.js';

const ATTACHMENTS_MAX = 20;

const fileOf = (projectId: string, fb: number, a: typeof feedbackAttachments.$inferSelect) => ({
  id: a.id,
  name: a.name,
  mime: a.mime,
  size: a.size,
  attachedAt: a.createdAt.toISOString(),
  url: `/api/projects/${projectId}/feedback/${feedbackKey(fb)}/attachments/${a.id}`,
});

async function holdsKey(projectId: string, seq: number): Promise<boolean> {
  const [row] = await db
    .select({ id: issues.id })
    .from(issues)
    .where(and(eq(issues.projectId, projectId), eq(issues.issSeq, seq)))
    .limit(1);
  return Boolean(row);
}

interface Named {
  fb: number[];
  iss: number[];
  betaFeedback: string[];
  betaIssues: string[];
}

async function linesOfThreads(
  rooms: readonly RoomRow[],
  threads: readonly string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>(threads.map((t) => [t, []]));
  if (rooms.length === 0 || threads.length === 0) return out;
  const roomIds = sql.join(
    rooms.map((r) => sql`${r.id}::uuid`),
    sql`, `,
  );
  const asked = sql.join(
    threads.map((t) => sql`${t}`),
    sql`, `,
  );
  // each branch by its own index (ISS-2304 r22): one OR walked the room's whole history for a thread under 200 lines
  const kinds = sql`(a.kind = 'message_in' OR (a.kind = 'routed' AND a.tool = 'master_post'))`;
  const found = (await db.execute(sql`
    SELECT t.thread AS at, l.text
      FROM unnest(ARRAY[${asked}]::text[]) AS t(thread)
      CROSS JOIN LATERAL (
        SELECT u.text FROM (
          (SELECT a.input->>'text' AS text, a.created_at
             FROM support_actions a
            WHERE a.room_id IN (${roomIds}) AND a.thread = t.thread AND ${kinds}
            ORDER BY a.created_at DESC LIMIT 200)
          UNION ALL
          (SELECT a.input->>'text' AS text, a.created_at
             FROM support_actions a
            WHERE a.room_id IN (${roomIds}) AND a.kind = 'message_in' AND a.external_id = t.thread
              AND a.thread IS DISTINCT FROM t.thread
            ORDER BY a.created_at DESC LIMIT 200)
          UNION ALL
          (SELECT a.input->>'text' AS text, a.created_at
             FROM support_actions a
            WHERE a.room_id IN (${roomIds}) AND a.tool = 'master_post' AND a.kind = 'routed'
              AND a.external_id = t.thread AND a.thread IS DISTINCT FROM t.thread
            ORDER BY a.created_at DESC LIMIT 200)
        ) u
         ORDER BY u.created_at DESC
         LIMIT 200
      ) l`)) as unknown as { at: string; text: string | null }[];
  for (const r of found) out.get(r.at)?.push(r.text ?? '');
  return out;
}

const FB_KEY = /\bFB-(\d{1,6})\b/g;
const SLUG_WORD = /[a-z0-9][a-z0-9_-]*[a-z0-9]/gi;

// FB keys go by the issue keys' rule (ISS-2400 c7): a key is the project's its message names, else, in a room of
// several projects, the reader's where it alone holds it, or where several do and the thread is the reader's.
async function feedbackKeysOwned(
  projectId: string,
  candidates: readonly KeyCandidate[],
  rooms: readonly RoomRow[],
  threads: readonly string[],
  linesOf: ReadonlyMap<string, readonly string[]>,
): Promise<Map<string, number[]>> {
  const keyed = threads.flatMap((t) =>
    (linesOf.get(t) ?? []).flatMap((line) => {
      const fb = [...line.matchAll(FB_KEY)].map((m) => Number(m[1]));
      return fb.length > 0 ? [{ thread: t, line, fb }] : [];
    }),
  );
  const out = new Map<string, number[]>(threads.map((t) => [t, []]));
  if (keyed.length === 0) return out;
  const words = [...new Set(keyed.flatMap((k) => k.line.toLowerCase().match(SLUG_WORD) ?? []))];
  const allSeqs = [...new Set(keyed.flatMap((k) => k.fb))];
  const [namedProjects, held] = await Promise.all([
    words.length
      ? db
          .select({ id: projects.id, slug: projects.slug })
          .from(projects)
          .where(
            and(
              inArray(sql`lower(${projects.slug})`, words),
              sql`${projects.orgId} = (SELECT org_id FROM projects WHERE id = ${projectId}::uuid)`,
            ),
          )
      : [],
    candidates.length > 1
      ? db
          .select({ projectId: feedback.projectId, seq: feedback.fbSeq })
          .from(feedback)
          .where(
            and(
              inArray(
                feedback.projectId,
                candidates.map((c) => c.id),
              ),
              inArray(feedback.fbSeq, allSeqs),
            ),
          )
      : [],
  ]);
  const threadProject = new Map<string, string | null>();
  for (const k of keyed) {
    const lower: string[] = [...(k.line.toLowerCase().match(SLUG_WORD) ?? [])];
    const given = namedProjects.filter((p) => lower.includes(p.slug.toLowerCase()));
    const mine = out.get(k.thread) as number[];
    for (const n of k.fb) {
      if (given.length > 0) {
        if (given.some((p) => p.id === projectId)) mine.push(n);
        continue;
      }
      if (candidates.length <= 1) {
        mine.push(n);
        continue;
      }
      const holders = new Set(held.filter((h) => h.seq === n).map((h) => h.projectId));
      if (!holders.has(projectId)) continue;
      if (holders.size === 1) {
        mine.push(n);
        continue;
      }
      if (!threadProject.has(k.thread) && rooms[0])
        threadProject.set(
          k.thread,
          await threadProjectOf(await roomsOnRid(rooms[0].rid), k.thread),
        );
      if (threadProject.get(k.thread) === projectId) mine.push(n);
    }
  }
  for (const [t, ns] of out) out.set(t, [...new Set(ns)]);
  return out;
}

async function namedInEach(
  projectId: string,
  rooms: readonly RoomRow[],
  threads: readonly string[],
): Promise<Map<string, Named>> {
  const [[project], linesOf, candidates] = await Promise.all([
    memoizedRead(`projectPrefixSlug:${projectId}`, () =>
      db
        .select({ prefix: projects.issuePrefix, slug: projects.slug })
        .from(projects)
        .where(eq(projects.id, projectId))
        .limit(1),
    ),
    linesOfThreads(rooms, threads),
    rooms[0] ? candidatesOfChatRoom(rooms[0]) : [],
  ]);
  const prefix = project?.prefix ?? 'ISS';
  const issueKey = new RegExp(`\\b${prefix}-(\\d{1,6})\\b`, 'g');
  const seqs = (lines: readonly string[], re: RegExp) => [
    ...new Set(lines.flatMap((l) => [...l.matchAll(re)].map((m) => Number(m[1])))),
  ];
  // a key the beta port paired (`ISS-626` for `FB-62`) names its dev item, and no dev issue of that number
  // a bare key is this project's only where the room's projects agree (`master-voice-reach.ts:projectOfKey`)
  const mineOf = new Map<string, number[]>();
  for (const thread of threads) {
    // a key several projects hold is the thread's own project's (its last master's) where that holds it
    const threadProject =
      candidates.length > 1 && rooms[0]
        ? await threadProjectOf(await roomsOnRid(rooms[0].rid), thread)
        : null;
    const mine: number[] = [];
    for (const n of seqs(linesOf.get(thread) ?? [], issueKey)) {
      if (candidates.length <= 1) {
        mine.push(n);
        continue;
      }
      const owner = await projectOfKey(candidates, prefix, n);
      if (owner === projectId) mine.push(n);
      else if (owner === null && threadProject === projectId && (await holdsKey(projectId, n)))
        mine.push(n);
    }
    mineOf.set(thread, mine);
  }
  const paired = await devItemsOfBetaKeys(project?.slug ?? '', [
    ...new Set([...mineOf.values()].flat().map((n) => `${prefix}-${n}`)),
  ]);
  const fbOf = await feedbackKeysOwned(projectId, candidates, rooms, threads, linesOf);
  const out = new Map<string, Named>();
  for (const thread of threads) {
    const named = mineOf.get(thread) ?? [];
    const keys = new Set(named.map((n) => `${prefix}-${n}`));
    const own = paired.filter((p) => keys.has(p.betaKey));
    const pairedSeqs = new Set(own.map((p) => Number(p.betaKey.replace(/\D+/g, ''))));
    out.set(thread, {
      fb: fbOf.get(thread) ?? [],
      iss: named.filter((n) => !pairedSeqs.has(n)),
      betaFeedback: own.flatMap((p) => (p.feedbackId ? [p.feedbackId] : [])),
      betaIssues: own.flatMap((p) => (p.issueId ? [p.issueId] : [])),
    });
  }
  return out;
}

export type LinkedRecord = LinkedItem & { id: string; own: boolean };

/** The feedback filed from the thread, the feedback and issues its lines name, and the issues they became. */
export async function linkedTo(
  projectId: string,
  rooms: readonly RoomRow[],
  thread: string,
): Promise<LinkedItem[]> {
  return ((await linkedToEach(projectId, rooms, [thread])).get(thread) ?? []).map(
    ({ id: _id, own: _own, ...item }) => item,
  );
}

interface Link {
  own: boolean;
  id: string;
  seq: number;
  title: string;
  issueId: string | null;
  phase: string | null;
}

function filedLinksOf(projectId: string, rooms: readonly RoomRow[], asked: readonly string[]) {
  return db
    .select({
      thread: supportFeedbackLinks.thread,
      own: sql<boolean>`${feedback.projectId} = ${projectId}::uuid`,
      id: feedback.id,
      seq: feedback.fbSeq,
      title: feedback.title,
      issueId: feedback.issueId,
      phase: supportFeedbackLinks.lastPhase,
    })
    .from(supportFeedbackLinks)
    .innerJoin(feedback, eq(feedback.id, supportFeedbackLinks.feedbackId))
    .where(
      and(
        inArray(
          supportFeedbackLinks.roomId,
          rooms.map((r) => r.id),
        ),
        inArray(supportFeedbackLinks.thread, asked),
      ),
    )
    .orderBy(asc(supportFeedbackLinks.createdAt));
}

export async function linkedToEach(
  projectId: string,
  rooms: readonly RoomRow[],
  threads: readonly string[],
): Promise<Map<string, LinkedRecord[]>> {
  const asked = [...new Set(threads)];
  const out = new Map<string, LinkedRecord[]>(asked.map((t) => [t, []]));
  if (asked.length === 0) return out;
  const [filedRows, mentionsOf] = await Promise.all([
    filedLinksOf(projectId, rooms, asked),
    namedInEach(projectId, rooms, asked),
  ]);
  const linksOf = new Map<string, Link[]>(
    asked.map((t) => [
      t,
      filedRows.filter((r) => r.thread === t).map(({ thread: _t, ...link }) => link),
    ]),
  );
  const mentionedOf = new Map(
    asked.map((t) => {
      const filed = new Set((linksOf.get(t) ?? []).map((l) => l.seq));
      return [t, (mentionsOf.get(t)?.fb ?? []).filter((n) => !filed.has(n))] as const;
    }),
  );
  const mentioned = [...new Set([...mentionedOf.values()].flat())];
  const betaFeedback = [...new Set(asked.flatMap((t) => mentionsOf.get(t)?.betaFeedback ?? []))];
  const issSeqs = [...new Set(asked.flatMap((t) => mentionsOf.get(t)?.iss ?? []))];
  const [rows, seqRows] = await Promise.all([
    mentioned.length > 0 || betaFeedback.length > 0
      ? db
          .select({
            id: feedback.id,
            seq: feedback.fbSeq,
            title: feedback.title,
            issueId: feedback.issueId,
          })
          .from(feedback)
          .where(
            and(
              eq(feedback.projectId, projectId),
              or(
                mentioned.length > 0 ? inArray(feedback.fbSeq, mentioned) : sql`false`,
                betaFeedback.length > 0 ? inArray(feedback.id, betaFeedback) : sql`false`,
              ),
            ),
          )
      : [],
    issSeqs.length
      ? db
          .select({ id: issues.id, seq: issues.issSeq })
          .from(issues)
          .where(and(eq(issues.projectId, projectId), inArray(issues.issSeq, issSeqs)))
      : [],
  ]);
  for (const t of asked) {
    const links = linksOf.get(t) ?? [];
    const seqsHere = mentionedOf.get(t) ?? [];
    const betaHere = mentionsOf.get(t)?.betaFeedback ?? [];
    for (const r of rows) {
      if (!seqsHere.includes(r.seq) && !betaHere.includes(r.id)) continue;
      if (!links.some((l) => l.id === r.id)) links.push({ ...r, own: true, phase: null });
    }
  }
  const namedIssuesOf = new Map(
    asked.map((t) => {
      const own = mentionsOf.get(t)?.iss ?? [];
      return [
        t,
        [
          ...seqRows.filter((r) => own.includes(r.seq)).map((r) => r.id),
          ...(mentionsOf.get(t)?.betaIssues ?? []),
        ],
      ] as const;
    }),
  );
  const fbIds = [...new Set(asked.flatMap((t) => (linksOf.get(t) ?? []).map((l) => l.id)))];
  const anyIssue = [...namedIssuesOf.values()].some((ids) => ids.length > 0);
  if (fbIds.length === 0 && !anyIssue) return out;
  const [files, routed] = await Promise.all([
    fbIds.length
      ? db
          .select()
          .from(feedbackAttachments)
          .where(inArray(feedbackAttachments.feedbackId, fbIds))
          .orderBy(asc(feedbackAttachments.createdAt))
      : [],
    fbIds.length
      ? db
          .select({
            feedbackId: feedbackRouteIssues.feedbackId,
            issueId: feedbackRouteIssues.issueId,
          })
          .from(feedbackRouteIssues)
          .where(inArray(feedbackRouteIssues.feedbackId, fbIds))
      : [],
  ]);
  const issueIdsOf = new Map(
    asked.map((t) => {
      const links = linksOf.get(t) ?? [];
      const ownFb = new Set(links.map((l) => l.id));
      return [
        t,
        [
          ...new Set([
            ...(namedIssuesOf.get(t) ?? []),
            ...routed.filter((r) => ownFb.has(r.feedbackId)).map((r) => r.issueId),
            ...links.flatMap((l) => (l.issueId ? [l.issueId] : [])),
          ]),
        ],
      ] as const;
    }),
  );
  const issueIds = [...new Set([...issueIdsOf.values()].flat())];
  const [named, issueRows, issueFiles] = await Promise.all([
    issueKeysAndTitles(projectId, issueIds),
    issueIds.length
      ? db
          .select({ id: issues.id, status: issues.status })
          .from(issues)
          .where(inArray(issues.id, issueIds))
      : [],
    issueIds.length
      ? db
          .select()
          .from(issueAttachments)
          .where(inArray(issueAttachments.issueId, issueIds))
          .orderBy(asc(issueAttachments.createdAt))
      : [],
  ]);
  for (const t of asked) {
    const links = linksOf.get(t) ?? [];
    if (links.length === 0 && (namedIssuesOf.get(t) ?? []).length === 0) continue;
    out.set(t, [
      ...feedbackItems(projectId, links, files),
      ...issueItems(issueIdsOf.get(t) ?? [], named, issueRows, issueFiles),
    ]);
  }
  return out;
}

function feedbackItems(
  projectId: string,
  links: readonly Link[],
  files: readonly (typeof feedbackAttachments.$inferSelect)[],
): LinkedRecord[] {
  // one row per attachment: a feedback linked twice (two link rows) must not list its files twice
  const filesOf = (feedbackId: string) => [
    ...new Map(files.filter((f) => f.feedbackId === feedbackId).map((f) => [f.id, f])).values(),
  ];
  return [...new Map(links.map((l) => [l.id, l])).values()].map((l) => ({
    id: l.id,
    own: l.own,
    key: feedbackKey(l.seq),
    title: l.title,
    kind: 'feedback',
    status: l.phase,
    files: filesOf(l.id)
      .slice(0, ATTACHMENTS_MAX)
      .map((f) => fileOf(projectId, l.seq, f)),
  }));
}

function issueItems(
  ids: readonly string[],
  named: ReadonlyMap<string, { key: string; title: string }>,
  issueRows: readonly { id: string; status: string }[],
  issueFiles: readonly (typeof issueAttachments.$inferSelect)[],
): LinkedRecord[] {
  return ids.flatMap((id): LinkedRecord[] => {
    const n = named.get(id);
    if (!n) return [];
    return [
      {
        id,
        own: true,
        key: n.key,
        title: n.title,
        kind: 'issue',
        status: issueRows.find((r) => r.id === id)?.status ?? null,
        files: issueFiles
          .filter((f) => f.issueId === id)
          .slice(0, ATTACHMENTS_MAX)
          .map((f) => ({
            id: f.id,
            name: f.name,
            mime: f.mime,
            size: f.size,
            attachedAt: f.createdAt.toISOString(),
            url: `/api/attachments/${f.id}/download`,
          })),
      },
    ];
  });
}
