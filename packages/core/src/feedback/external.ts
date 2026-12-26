/**
 * Feedback a person outside Forge files through a channel the project opened (`feedback-triage`
 * `intake`): a widget visitor on a client site. The item is the same row `createFeedback` writes,
 * through the same preparation and the same insert under the project's feedback lock; what differs
 * is who stands behind it. A visitor is never a Forge user, so the row's reporter is the channel's
 * own account (a widget binding's, `widget_principals`), which is a member of nothing and so holds
 * no permission to ask `can()` about: the channel's session, checked by the caller against the
 * binding a project admin created, is the authority, as a Sentry binding is for error intake.
 * Beside the row goes the external reporter record: who the visitor said they are, the page, and the
 * SHA-256 of their private status link.
 */

import {
  type CreateFeedbackRequest,
  type FeedbackPhase,
  feedbackKey,
} from '@forge/contracts/feedback';
import type { FeedbackExternalChannel } from '@forge/contracts/widget';
import { and, eq, inArray } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { feedback, feedbackMessages } from '../db/schema-feedback.js';
import { feedbackExternalReporters } from '../db/schema-feedback-external.js';
import { projects } from '../db/schema-projects.js';
import { dataPolicyOf, storedDeep, storedText } from '../lib/data-egress.js';
import type { Refusal } from '../lib/refusal.js';
import { feedbackEgress } from './egress.js';
import { embedFeedbackLater } from './embeddings.js';
import { linkedOf, phaseIn, phaseOfRow, routeView } from './list-read.js';
import type { Row } from './read.js';
import { insertFeedbackIn, inTx, lockFeedback, preparedFeedback } from './service.js';
import { toldOf } from './told.js';

/** Who filed an item from outside Forge, as the channel identified them. */
export interface ExternalReporter {
  channel: FeedbackExternalChannel;
  bindingId: string;
  visitorId: string;
  email: string | null;
  name: string | null;
  signedUserId: string | null;
  /** Where they were, as the host page reported it: stored as data. */
  pageContext: Record<string, unknown> | null;
  /** The SHA-256 of the status link a widget visitor is handed once; null on every other channel. */
  statusTokenHash: string | null;
}

export type ExternalFiling =
  | { ok: true; id: string; key: string; created: boolean }
  | { ok: false; refusals: Refusal[] };

/**
 * File one item for an external reporter. `within.before` runs first inside the transaction and may
 * refuse, which files nothing; `within.after` writes the channel's own record of the filing in the
 * same transaction, so the item and that record land together or not at all.
 */
export async function fileExternalFeedback(input: {
  projectId: string;
  /** The channel's own account the row names as its reporter. */
  filedAs: string;
  request: CreateFeedbackRequest;
  reporter: ExternalReporter;
  /** One item per key: the channel's own id for what it files, so a retried confirm files nothing twice. */
  dedupKey: string;
  within?: {
    before?: (tx: Tx) => Promise<Refusal | null>;
    after?: (tx: Tx, filed: { id: string; key: string; created: boolean }) => Promise<void>;
  };
}): Promise<ExternalFiling> {
  const { projectId, reporter } = input;
  const [account] = await db
    .select({ kind: users.kind })
    .from(users)
    .where(eq(users.id, input.filedAs))
    .limit(1);
  if (account?.kind !== 'agent') {
    // a person's account is never the stand-in for somebody outside Forge: their name would be on
    // an item they did not file, and their permissions would be what the channel ran under
    throw new Error(
      `feedback: an external reporter is filed as a channel's own agent account, and ${input.filedAs} is ${account ? 'a person' : 'no account'}`,
    );
  }
  const actor = { userId: input.filedAs, agency: 'agent' as const };
  const prepared = await preparedFeedback(projectId, actor, input.request);
  if (!prepared.ok) return prepared;
  const level = await dataPolicyOf(projectId);
  const kept = (text: string | null) => (text === null ? null : storedText(level, text).text);
  let id = '';
  let key = '';
  let created = true;
  const refusals = await inTx(async (tx) => {
    await lockFeedback(tx, projectId);
    const refused = await input.within?.before?.(tx);
    if (refused) return [refused];
    const [twin] = await tx
      .select({ id: feedback.id, seq: feedback.fbSeq })
      .from(feedback)
      .where(and(eq(feedback.projectId, projectId), eq(feedback.dedupKey, input.dedupKey)));
    if (twin) {
      id = twin.id;
      key = feedbackKey(twin.seq);
      created = false;
    } else {
      id = await insertFeedbackIn(tx, { ...prepared.values, dedupKey: input.dedupKey });
      const [row] = await tx
        .select({ seq: feedback.fbSeq })
        .from(feedback)
        .where(eq(feedback.id, id));
      key = feedbackKey(row?.seq ?? 0);
      await tx.insert(feedbackExternalReporters).values({
        feedbackId: id,
        projectId,
        channel: reporter.channel,
        bindingId: reporter.bindingId,
        visitorId: reporter.visitorId,
        email: kept(reporter.email),
        name: kept(reporter.name),
        signedUserId: kept(reporter.signedUserId),
        pageContext: reporter.pageContext ? storedDeep(level, reporter.pageContext) : null,
        statusTokenHash: reporter.statusTokenHash,
      });
    }
    await input.within?.after?.(tx, { id, key, created });
    return null;
  });
  if (refusals) return { ok: false, refusals };
  if (created) embedFeedbackLater(id);
  return { ok: true, id, key, created };
}

/** What a status link may say of the item it was handed for, and nothing of who handles it. */
export interface ExternalFeedbackStatus {
  key: string;
  title: string;
  phase: Awaited<ReturnType<typeof phaseOfRow>>;
  route: Row['route'];
  redacted: boolean;
  filedAt: Date;
  updatedAt: Date;
}

/** The item a status link's SHA-256 names, or null where none does. */
export async function externalFeedbackStatus(
  statusTokenHash: string,
): Promise<ExternalFeedbackStatus | null> {
  const [hit] = await db
    .select({ row: feedback })
    .from(feedbackExternalReporters)
    .innerJoin(feedback, eq(feedback.id, feedbackExternalReporters.feedbackId))
    .where(eq(feedbackExternalReporters.statusTokenHash, statusTokenHash))
    .limit(1);
  if (!hit) return null;
  const { row } = hit;
  return {
    key: feedbackKey(row.fbSeq),
    title: row.title,
    phase: await phaseOfRow(row.projectId, row),
    route: row.route,
    redacted: row.redactedAt !== null,
    filedAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Where each of these items stands, as every reader sees it (the stored status read with the work it
 * was routed to): a channel that follows what it filed reads this, never the stored status alone.
 */
export async function externalItemPhases(
  projectId: string,
  feedbackIds: readonly string[],
): Promise<Map<string, { key: string; phase: Awaited<ReturnType<typeof phaseOfRow>> }>> {
  if (feedbackIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(feedback)
    .where(and(eq(feedback.projectId, projectId), inArray(feedback.id, [...feedbackIds])));
  const linked = await linkedOf(projectId, rows);
  return new Map(rows.map((r) => [r.id, { key: feedbackKey(r.fbSeq), phase: phaseIn(r, linked) }]));
}

/**
 * Each item's key and the slug of the project it was filed in, whichever project that is: a channel
 * records into a project it follows (ISS-874), so an item a room's action names may live outside the
 * room's own project, and a key read only within it came back empty for every such record
 * (ISS-1243: 35 of 35 cross-project `feedback_recorded` actions).
 */
export async function feedbackKeysOf(
  feedbackIds: readonly string[],
): Promise<Map<string, { key: string; project: string }>> {
  if (feedbackIds.length === 0) return new Map();
  const found = await db
    .select({ id: feedback.id, seq: feedback.fbSeq, project: projects.slug })
    .from(feedback)
    .innerJoin(projects, eq(projects.id, feedback.projectId))
    .where(inArray(feedback.id, [...feedbackIds]));
  return new Map(found.map((r) => [r.id, { key: feedbackKey(r.seq), project: r.project }]));
}

/**
 * A note core writes on an item a channel filed, as the channel's own account (ISS-1243: the owner's
 * approval in a room thread of the item recorded from it): an internal note for the project's
 * people, stored under the project's data policy, never a message to its reporters. No person's
 * permission is read: the channel's act that wrote it was checked by its caller.
 */
export async function noteOnFiled(input: {
  projectId: string;
  itemId: string;
  by: string;
  body: string;
}): Promise<void> {
  const body = storedText(await dataPolicyOf(input.projectId), input.body.trim()).text;
  await db.insert(feedbackMessages).values({
    projectId: input.projectId,
    feedbackId: input.itemId,
    audience: 'internal',
    body,
    recipients: [],
    sentBy: input.by,
    sentAgency: 'agent',
  });
}

/** Where an item a channel followed stands, and what it told its reporter there (ISS-1032). */
export interface ExternalItemResult {
  key: string;
  phase: FeedbackPhase;
  /** The route that settled it: a duplicate's is its original's, whose answer or reason it carries. */
  route: Row['route'];
  /** The answer its reporter reads; null where none was given or the data policy withholds it. */
  answer: string | null;
  /** The reason of the decline it stands under; null likewise. */
  declined: string | null;
  /** What carried it live: its issues' or its requirement's titles; empty for any other route. */
  shipped: string[];
  /** The issues that carried it, by id, whose notes say what the team found (ISS-1091). */
  carrierIssueIds: string[];
  /** The project's data policy keeps the item's words from an agent. */
  withheld: boolean;
}

/**
 * What each of these items told its reporter, read as every door reads it (`told.ts:toldOf`), for a
 * channel's agent session to relay: the route that settled it, with its answer or decline reason as
 * the project's data policy lets them reach an agent. Nothing is copied onto the channel's link.
 */
export async function externalItemResults(
  projectId: string,
  feedbackIds: readonly string[],
): Promise<Map<string, ExternalItemResult>> {
  if (feedbackIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(feedback)
    .where(and(eq(feedback.projectId, projectId), inArray(feedback.id, [...feedbackIds])));
  const linked = await linkedOf(projectId, rows);
  // a duplicate was settled by its original: the answer or decline its reporter reads is the original's
  const sayerOf = (r: Row) =>
    r.route === 'duplicate' && r.duplicateOf ? (linked.roots.get(r.duplicateOf) ?? r) : r;
  const sayers = [...new Map(rows.map((r) => [sayerOf(r).id, sayerOf(r)])).values()];
  // the session handed the result is an agent: the words reach it as they reach any agent
  const { withhold, shown } = feedbackEgress(await dataPolicyOf(projectId), 'agent');
  const told = await toldOf(
    projectId,
    sayers.map((s) => ({
      id: s.id,
      phase: phaseIn(s, linked),
      route: routeView(s, linked),
      reporter: { agency: s.reporterAgency },
    })),
    withhold,
  );
  // what the team built for it, as its carriers are titled: a dropped issue carried nothing
  const carriedBy = (s: Row) =>
    s.route === 'issue'
      ? (linked.routeIssues.get(s.id) ?? []).flatMap((id) => {
          const i = linked.issues.get(id);
          return i && i.status !== 'dropped' ? [{ id, title: i.title }] : [];
        })
      : [];
  const shippedOf = (s: Row): string[] => {
    if (s.route === 'issue') return carriedBy(s).map((i) => i.title);
    const req = s.route === 'new_requirement' && s.routedRequirementId;
    return req ? [linked.requirements.get(req)?.title ?? ''].filter(Boolean) : [];
  };
  return new Map(
    rows.map((r) => {
      const sayer = sayerOf(r);
      const said = told.get(sayer.id);
      if (!said)
        throw new Error(`feedback: what item ${sayer.id} told its reporter does not read back`);
      const words = shown(
        { answer: withhold ? null : said.answer, declined: said.declined },
        `what ${feedbackKey(sayer.fbSeq)} told its reporter`,
      );
      const result: ExternalItemResult = {
        key: feedbackKey(r.fbSeq),
        phase: phaseIn(r, linked),
        route: sayer.route,
        answer: words.answer,
        declined: words.declined,
        shipped: shippedOf(sayer),
        carrierIssueIds: carriedBy(sayer).map((i) => i.id),
        withheld: withhold,
      };
      return [r.id, result];
    }),
  );
}

/** A redaction takes the external reporter's own data with the rest of what they gave (UC15). */
export async function redactExternalReporterIn(tx: Tx, feedbackId: string): Promise<void> {
  await tx
    .update(feedbackExternalReporters)
    .set({ email: null, name: null, signedUserId: null, pageContext: null })
    .where(eq(feedbackExternalReporters.feedbackId, feedbackId));
}
