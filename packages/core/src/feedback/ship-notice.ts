// "Reporter told": whether the reporter heard that an item's work shipped, read off the record of the
// telling, never off a flag that could drift from it. A release's notice that reached their bell tells
// them (`notifications/notify-feedback.ts`); so does a message to reporters sent once the work shipped,
// or a relay a person recorded for a reporter no bell reaches (a reporters message with no recipient).
// A reporter that is an agent has no bell: it hears through its own read of the item, whose standing
// asks it to confirm or reopen from the moment the work shipped (REQ-66 BC-8), so it owes nobody a relay.
// While nothing told them, the item owes a holder of feedback.approve that relay (`standing.ts`),
// unless its work shipped before this project's releases sent any notice: that item reads a named,
// dated state of its own, owes nobody, and anyone who wants to may still tell the reporter now.

import type { FeedbackNotTold, FeedbackPhase, FeedbackShipNotice } from '@forge/contracts/feedback';
import { feedbackShippedPrefix } from '@forge/contracts/notifications';
import { type Said, say, sayEn } from '@forge/contracts/said';
import { and, desc, eq, inArray, like, ne, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { memoizedPerId, onePerProject, rowsPerProject } from '../db/read-memo.js';
import {
  issues,
  notificationDeliveryMembers,
  notifications,
  pipelineRuns,
  users,
} from '../db/schema.js';
import { feedback, feedbackMessages, feedbackRouteIssues } from '../db/schema-feedback.js';
import { pipelineOutbox } from '../db/schema-outbox.js';
import { personLabel } from '../lib/people.js';
import { holderNames } from '../permissions/index.js';
import { type ShippedRelease, shippedReleasesOf } from '../pipeline/index.js';

const SHIPPED_PHASES: readonly FeedbackPhase[] = ['resolved', 'verified'];

interface Shipped {
  at: Date | null;
  release: string | null;
}

export interface ShipNoticeItem {
  id: string;
  route: string | null;
  phase: FeedbackPhase;
  reporterAgency: 'human' | 'agent';
}

/**
 * When and in which release each item's work shipped, off its carriers: the latest release one of them
 * shipped in, read as the issue's own `shippedIn` and its progress read it
 * (`pipeline/release-runs.ts:shippedReleasesOf`), else the latest moment one was merged (a carrier
 * closed by hand has no release).
 */
async function shippedOf(
  projectId: string,
  feedbackIds: readonly string[],
): Promise<Map<string, Shipped>> {
  const carriers = await ofItems('shipCarriers', projectId, feedbackIds, carriersIn);
  const byProject = new Map<string, string[]>();
  for (const c of carriers)
    byProject.set(c.issueProjectId, [...(byProject.get(c.issueProjectId) ?? []), c.issueId]);
  const releases = new Map<string, ShippedRelease>();
  const read = await Promise.all(
    [...byProject].map(([projectId, ids]) => shippedReleasesOf(projectId, ids)),
  );
  for (const shipped of read) for (const [id, r] of shipped) releases.set(id, r);
  const out = new Map<string, Shipped>();
  for (const c of carriers) {
    const latest = out.get(c.feedbackId) ?? { at: null, release: null };
    const release = releases.get(c.issueId);
    const at = release ? new Date(release.at) : (c.mergedAt ?? c.closedAt);
    if (latest.at === null || at > latest.at) {
      out.set(c.feedbackId, { at, release: release?.version ?? null });
    }
  }
  return out;
}

/** The items of these projects routed to issues that may read shipped (`standing.ts:phaseOf`). */
const shippedItemsSql = (projectIds: readonly string[]) =>
  and(
    inArray(feedback.projectId, [...projectIds]),
    eq(feedback.route, 'issue'),
    inArray(feedback.status, ['triaged', 'verified']),
  );

const carriersIn = (projectIds: readonly string[]) =>
  db
    .select({
      projectId: feedback.projectId,
      feedbackId: feedbackRouteIssues.feedbackId,
      issueId: issues.id,
      issueProjectId: issues.projectId,
      mergedAt: issues.mergedAt,
      closedAt: issues.updatedAt,
    })
    .from(feedback)
    .innerJoin(feedbackRouteIssues, eq(feedbackRouteIssues.feedbackId, feedback.id))
    .innerJoin(issues, eq(issues.id, feedbackRouteIssues.issueId))
    .where(and(shippedItemsSql(projectIds), ne(issues.status, 'dropped')));

/**
 * Of a ship notice's rows of every project the request reads, those of `feedbackIds`: one statement
 * whichever project's list asks first, where a read once a wave of feedback ids was sent five to
 * eight times a read of a person's projects on forge-dev (ISS-2304).
 */
async function ofItems<R extends { projectId: string; feedbackId: string }>(
  key: string,
  projectId: string,
  feedbackIds: readonly string[],
  read: (projectIds: readonly string[]) => PromiseLike<R[]>,
): Promise<R[]> {
  const asked = new Set(feedbackIds);
  const rows = await rowsPerProject(key, projectId, read, (r) => r.projectId);
  return rows.filter((r) => asked.has(r.feedbackId));
}

/**
 * When this project's releases began telling reporters: the first `release.shipped` it put on the
 * outbox, the event every ship notice is sent from. Null while none has.
 */
export async function noticesBeganIn(projectId: string): Promise<Date | null> {
  // every project's asks before the quiet point are one read (ISS-1070 r6)
  const at = await onePerProject('noticesBegan', projectId, async (ids) => {
    const rows = await db
      .select({
        projectId: pipelineOutbox.projectId,
        at: sql<Date | null>`min(${pipelineOutbox.createdAt})`,
      })
      .from(pipelineOutbox)
      .where(
        and(
          eq(pipelineOutbox.type, 'release.shipped'),
          inArray(pipelineOutbox.projectId, [...ids]),
        ),
      )
      .groupBy(pipelineOutbox.projectId);
    return new Map(rows.flatMap((r) => (r.projectId ? [[r.projectId, r.at] as const] : [])));
  });
  return at == null ? null : new Date(at);
}

const day = (at: Date) => at.toISOString().slice(0, 10);

interface SentNotice {
  feedbackId: string;
  at: Date;
  delivered: number;
  release: string | null;
}

/** The latest release notice written for each item, with how many bells it reached and its release. */
function noticesOf(feedbackIds: readonly string[]): Promise<Map<string, SentNotice>> {
  // an item's notices are its own: every project's asks are one read (ISS-1070 r6)
  return memoizedPerId('shipNotices', feedbackIds, noticesRead);
}

async function noticesRead(feedbackIds: readonly string[]): Promise<Map<string, SentNotice>> {
  // each notice's release read in its own statement, from the run its key names after the item's
  // prefix: a second read of the runs came a wave later, on forge-dev every read (ISS-1070 r19)
  const rows = await db
    .select({
      dedupeKey: notifications.dedupeKey,
      createdAt: notifications.createdAt,
      delivered: sql<number>`(SELECT count(*)::int FROM ${notificationDeliveryMembers} m WHERE m.notification_id = ${notifications.id})`,
      version: pipelineRuns.releaseVersion,
    })
    .from(notifications)
    .leftJoin(
      pipelineRuns,
      sql`${pipelineRuns.id} = nullif(regexp_replace(${notifications.dedupeKey}, '^[^:]*:[^:]*:', ''), '')::uuid`,
    )
    .where(
      or(
        ...feedbackIds.map((id) => like(notifications.dedupeKey, `${feedbackShippedPrefix(id)}%`)),
      ),
    )
    .orderBy(desc(notifications.createdAt));
  const out = new Map<string, SentNotice>();
  for (const r of rows) {
    const id = feedbackIds.find((f) => r.dedupeKey?.startsWith(feedbackShippedPrefix(f)));
    if (!id || out.has(id)) continue;
    out.set(id, {
      feedbackId: id,
      at: r.createdAt,
      delivered: r.delivered,
      release: r.version ?? null,
    });
  }
  return out;
}

interface SentMessage {
  feedbackId: string;
  at: Date;
  by: string;
  /** The writer's name (`lib/people.ts:personLabel`), read with the message. */
  byName: string | null;
  relayed: boolean;
}

/** Every message to reporters on these items, newest first: a bell's or, with no recipient, a relay. */
async function reporterMessagesOf(
  projectId: string,
  feedbackIds: readonly string[],
): Promise<SentMessage[]> {
  const rows = (await ofItems('reporterMessages', projectId, feedbackIds, messageRowsIn)).sort(
    (a, b) => b.at.getTime() - a.at.getTime(),
  );
  return rows.map(({ displayName, email, projectId: _p, ...r }) => ({
    ...r,
    byName: email === null ? null : personLabel({ displayName, email }),
    relayed: r.recipients.length === 0,
  }));
}

const messageRowsIn = (projectIds: readonly string[]) =>
  db
    .select({
      projectId: feedback.projectId,
      feedbackId: feedbackMessages.feedbackId,
      at: feedbackMessages.createdAt,
      by: feedbackMessages.sentBy,
      recipients: feedbackMessages.recipients,
      // the writer's name read with the message, not by a read of its own a wave later (ISS-1070 r19)
      displayName: users.displayName,
      email: users.email,
    })
    .from(feedback)
    .innerJoin(feedbackMessages, eq(feedbackMessages.feedbackId, feedback.id))
    .leftJoin(users, eq(users.id, feedbackMessages.sentBy))
    .where(and(shippedItemsSql(projectIds), ne(feedbackMessages.audience, 'internal')))
    .orderBy(desc(feedbackMessages.createdAt));

function untoldReason(notice: SentNotice | undefined, shipped: Shipped, began: Date | null): Said {
  if (began) return say('feedback.notice.before', { date: day(began) });
  if (notice) return say('feedback.notice.turnedOff');
  return shipped.release
    ? say('feedback.notice.silent', { release: shipped.release })
    : say('feedback.notice.noRelease');
}

/** How a person told the reporter, by name where the record has one. */
function toldBy(relayed: boolean, by: string | null): Said {
  if (relayed)
    return by ? say('feedback.told.relayed', { by }) : say('feedback.told.relayedUnnamed');
  return by ? say('feedback.told.message', { by }) : say('feedback.told.messageUnnamed');
}

/** An agent reporter's telling: its own read of the item asks it once the work shipped. */
function askedOnRead(at: Date, release: string | null): FeedbackShipNotice {
  const told = say('feedback.told.agentAsked');
  return {
    state: 'told',
    how: 'asked',
    at: at.toISOString(),
    release,
    by: null,
    shipped: { at: at.toISOString(), release },
    told: sayEn(told),
    says: { told },
  };
}

/**
 * Each shipped item's notice: told by the release's notice, else by a message or relay sent since the
 * work shipped, else why nobody told the reporter. Items that have not shipped read null.
 */
export async function shipNoticesOf(
  projectId: string,
  items: readonly ShipNoticeItem[],
): Promise<Map<string, FeedbackShipNotice | null>> {
  const out = new Map<string, FeedbackShipNotice | null>(items.map((i) => [i.id, null]));
  const shippedItems = items.filter((i) => i.route === 'issue' && SHIPPED_PHASES.includes(i.phase));
  if (shippedItems.length === 0) return out;
  const ids = shippedItems.map((i) => i.id);
  const [shipped, notices, messages, began] = await Promise.all([
    shippedOf(projectId, ids),
    noticesOf(ids),
    reporterMessagesOf(projectId, ids),
    noticesBeganIn(projectId),
  ]);
  const names = new Map(
    messages.flatMap((m) => (m.byName === null ? [] : [[m.by, m.byName] as const])),
  );
  for (const item of shippedItems) {
    const ship = shipped.get(item.id) ?? { at: null, release: null };
    if (item.reporterAgency === 'agent' && ship.at) {
      out.set(item.id, askedOnRead(ship.at, ship.release));
      continue;
    }
    const notice = notices.get(item.id);
    if (notice && notice.delivered > 0) {
      out.set(item.id, {
        state: 'told',
        how: 'notice',
        at: notice.at.toISOString(),
        release: notice.release,
        by: null,
        shipped: { at: ship.at?.toISOString() ?? null, release: ship.release ?? notice.release },
        told: null,
        says: { told: null },
      });
      continue;
    }
    const since = ship.at;
    const message = messages.find(
      (m) => m.feedbackId === item.id && (since === null || m.at >= since),
    );
    if (message) {
      const by = names.get(message.by) ?? null;
      const told = toldBy(message.relayed, by);
      out.set(item.id, {
        state: 'told',
        how: message.relayed ? 'relayed' : 'message',
        at: message.at.toISOString(),
        release: ship.release,
        by,
        shipped: { at: ship.at?.toISOString() ?? null, release: ship.release },
        told: sayEn(told),
        says: { told },
      });
      continue;
    }
    const before = !notice && ship.at !== null && began !== null && ship.at < began;
    const reason = untoldReason(notice, ship, before ? began : null);
    out.set(item.id, {
      state: 'not_told',
      reason: sayEn(reason),
      says: { reason },
      shipped: { at: ship.at?.toISOString() ?? null, release: ship.release },
      beforeNotices: before,
      noticesBegan: began?.toISOString() ?? null,
    });
  }
  return out;
}

export async function shipNoticeOf(
  projectId: string,
  item: ShipNoticeItem,
): Promise<FeedbackShipNotice | null> {
  return (await shipNoticesOf(projectId, [item])).get(item.id) ?? null;
}

export interface UntoldAmong {
  /** Resolved items no notice, message or relay told, shipped once notices existed: a relay is owed. */
  untold: Set<string>;
  /** Shipped items nothing told whose work shipped before the project's first release notice. */
  beforeNotices: Set<string>;
  /** That first notice, when the project has sent one. */
  noticesBegan: string | null;
  /** Who holds feedback.approve, by name, read only where a relay is owed. */
  relayHolders: string[];
}

/**
 * Of shipped items on issues, those whose reporter nothing told: owed a relay (`standing.ts`), or
 * shipped before this project's releases told anyone, which owes nobody and is counted apart.
 */
export async function untoldAmong(
  projectId: string,
  shipped: readonly ShipNoticeItem[],
): Promise<UntoldAmong> {
  const out: UntoldAmong = {
    untold: new Set(),
    beforeNotices: new Set(),
    noticesBegan: null,
    relayHolders: [],
  };
  if (shipped.length === 0) return out;
  const phases = new Map(shipped.map((i) => [i.id, i.phase]));
  for (const [id, n] of await shipNoticesOf(projectId, shipped)) {
    if (n?.state !== 'not_told') continue;
    out.noticesBegan = n.noticesBegan;
    if (n.beforeNotices) out.beforeNotices.add(id);
    else if (phases.get(id) === 'resolved') out.untold.add(id);
  }
  if (out.untold.size > 0) out.relayHolders = await holderNames('feedback.approve', projectId);
  return out;
}

export const NONE_UNTOLD: UntoldAmong = {
  untold: new Set(),
  beforeNotices: new Set(),
  noticesBegan: null,
  relayHolders: [],
};

/** Which way a shipped item's reporter was not told, or null where they were (or it has not shipped). */
export const notToldOf = (id: string, u: UntoldAmong): FeedbackNotTold | null =>
  u.untold.has(id) ? 'owed' : u.beforeNotices.has(id) ? 'before_notices' : null;
