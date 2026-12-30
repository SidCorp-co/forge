import {
  type FeedbackAttachmentView,
  type FeedbackDecisionView,
  type FeedbackMessageView,
  type FeedbackPhase,
  type FeedbackSummary,
  type FeedbackVerifiedView,
  type FeedbackView,
  feedbackKey,
} from '@forge/contracts/feedback';
import type { ActorAgency, ProjectPermission } from '@forge/contracts/permissions';
import { requirementKey } from '@forge/contracts/requirements';
import { type Said, say, verbatim } from '@forge/contracts/said';
import { and, asc, count, desc, eq, inArray } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import {
  feedback,
  feedbackAttachments,
  feedbackDecisions,
  feedbackMessages,
} from '../db/schema-feedback.js';
import { suggestions } from '../db/schema-suggestions.js';
import { findIssueById, isUuid } from '../issues/index.js';
import { dataPolicyOf } from '../lib/data-egress.js';
import { userNames } from '../lib/people.js';
import { notFound } from '../middleware/route-errors.js';
import { holds, masterFactsOf, requireDeclaredOn } from '../permissions/index.js';
import { rowIn as requirementRowIn } from '../requirements/index.js';
import { confirmWaitMetOf } from './confirm-wait-facts.js';
import { confirmWaitsOf } from './confirm-wait-read.js';
import { feedbackEgress, type ReadDoor, WITHHELD } from './egress.js';
import { linkedOf, summaryOf } from './list-read.js';
import { shipEvidenceOfShipped } from './loop-close.js';
import { occurrencesOf } from './occurrences.js';
import { questionsOnFeedback, questionViewsOf } from './questions-read.js';
import { reportersOf } from './reporters.js';
import { clarificationRefusal, redactedRefusal } from './rules.js';
import { productsOfAccounts } from './server-keys.js';
import { shipNoticeOf } from './ship-notice.js';
import { clarificationViewOf, shownClarification } from './told.js';
import { recordCheckOf, verifyHeldOf } from './verify-window.js';
import { routeAsksOf, viewerCanIn, viewerCanOf } from './viewer-can.js';

export interface FeedbackActor {
  userId: string;
  agency: ActorAgency;
}

export type Row = typeof feedback.$inferSelect;

/** An item of `projectId` by uuid, `FB-n` or `n`, locked for update when asked; 404 otherwise. */
export async function feedbackBodyOf(projectId: string, itemId: string): Promise<string | null> {
  return (await rowIn(db, projectId, itemId).catch(() => null))?.body ?? null;
}

export async function rowIn(tx: Tx, projectId: string, ref: string, lock = false): Promise<Row> {
  const seq = /^(?:FB-)?(\d{1,9})$/i.exec(ref.trim())?.[1];
  const uuid = isUuid(ref) ? ref : null;
  if (!seq && !uuid) throw notFound(`"${ref}" is neither a feedback uuid nor a key like FB-12`);
  const query = tx
    .select()
    .from(feedback)
    .where(
      and(
        eq(feedback.projectId, projectId),
        seq ? eq(feedback.fbSeq, Number(seq)) : eq(feedback.id, uuid as string),
      ),
    );
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw notFound(`project ${projectId} holds no feedback ${ref}`);
  return row;
}

/** The keys of the items marked duplicates of `feedbackId`, oldest first. */
export async function duplicateKeysOf(tx: Tx, feedbackId: string): Promise<string[]> {
  const rows = await tx
    .select({ seq: feedback.fbSeq })
    .from(feedback)
    .where(eq(feedback.duplicateOf, feedbackId))
    .orderBy(asc(feedback.fbSeq));
  return rows.map((r) => feedbackKey(r.seq));
}

export interface TargetRequirement {
  id: string;
  key: string;
  status: string;
}

/** The requirement an item is about: its target, or the requirement its target issue delivers. */
export async function targetRequirementOf(tx: Tx, row: Row): Promise<TargetRequirement | null> {
  const id =
    row.requirementId ??
    (row.issueId ? ((await findIssueById(row.issueId))?.requirementId ?? null) : null);
  if (!id) return null;
  const req = await requirementRowIn(tx, row.projectId, id);
  return { id: req.id, key: requirementKey(req.reqSeq), status: req.status };
}

/** The person's reason on each accepted suggestion a decision came from (ISS-281): the triage the
 *  accept wrote carries the agent's note as its own reason, so the accept's is read off the row. */
async function acceptReasonsOf(
  ids: readonly (string | null)[],
): Promise<Map<string, string | null>> {
  const named = [...new Set(ids.filter((id): id is string => id !== null))];
  if (named.length === 0) return new Map();
  const rows = await db
    .select({ id: suggestions.id, reason: suggestions.reason })
    .from(suggestions)
    .where(and(inArray(suggestions.id, named), eq(suggestions.status, 'accepted')));
  return new Map(rows.map((r) => [r.id, r.reason]));
}

type Facts = Parameters<typeof holds>[0];

/**
 * What the viewer may do to the item now, read off their permissions and its phase. Triage and the
 * loop close's acts never hold together: triage while it is new, reopened or triaged, verify and
 * ask-to-verify only once it reads resolved, reopen once it reads resolved or verified (feedback-lifecycle), so a page shows one or the other.
 */
export function canOf(i: {
  facts: Facts;
  /** What the project's `approvals.triage` asks of whoever routes the item (ISS-639). */
  routeAsks: ProjectPermission;
  row: Row;
  phase: FeedbackPhase;
  userId: string;
  canSeeNotes: boolean;
}): Omit<FeedbackView['can'], 'tellShipped' | 'answerClarification'> {
  const { facts, row, phase } = i;
  const approver = holds(facts, 'feedback.approve');
  const untriaged = phase === 'new' || phase === 'reopened';
  return {
    triage: holds(facts, i.routeAsks) && (untriaged || phase === 'triaged'),
    // feedback-lifecycle draws declined from triaged, which reads planned while something carries it
    drop: approver && phase === 'planned',
    // owner, 2026-10-07: anyone on the project may confirm a fix, not only a BA
    verify: phase === 'resolved',
    // a verified item is reopened as a resolved one is (D5): its verify may have been by ship
    reopen:
      (approver || i.userId === row.reportedBy) && (phase === 'resolved' || phase === 'verified'),
    askVerify: approver && i.userId !== row.reportedBy && phase === 'resolved',
    redact: holds(facts, 'feedback.redact') && row.redactedAt === null,
    retarget: approver && row.contractVersion === null,
    snooze: approver && untriaged,
    message: approver,
    note: i.canSeeNotes,
    attach: holds(facts, 'project.write') && row.redactedAt === null,
    // the route's own rule, so the form is offered exactly where a send would be taken
    clarify:
      holds(facts, 'project.write') &&
      redactedRefusal(row.redactedAt) === null &&
      clarificationRefusal(phase) === null,
  };
}

type MessageRow = typeof feedbackMessages.$inferSelect;

function messageViewsOf(
  rows: readonly MessageRow[],
  names: Map<string, string>,
  withhold: boolean,
): FeedbackMessageView[] {
  return rows.map((m) => ({
    id: m.id,
    audience: m.audience,
    text: withhold ? WITHHELD : m.body,
    writtenLang: withhold ? null : m.writtenLang,
    sentBy: m.sentBy,
    sentByName: names.get(m.sentBy) ?? null,
    sentAgency: m.sentAgency,
    sentAt: m.createdAt.toISOString(),
    recipients: m.recipients.map((id) => ({ id, name: names.get(id) ?? null })),
    relayed: m.audience !== 'internal' && m.recipients.length === 0,
  }));
}

type AttachmentRow = typeof feedbackAttachments.$inferSelect;

/** The item's files, its own and those of the duplicates merged into it, each naming who attached it. */
function attachmentViewsOf(
  rows: readonly { a: AttachmentRow; from: string | null }[],
  o: { names: Map<string, string>; withhold: boolean; base: string },
): FeedbackAttachmentView[] {
  return rows.map(({ a, from }) => ({
    id: a.id,
    redacted: a.redacted,
    from,
    name: o.withhold ? 'withheld' : a.name,
    mime: a.mime,
    size: a.size,
    label: a.label,
    flagged: a.flagged,
    uploadedBy: a.uploadedBy,
    uploadedByName: o.names.get(a.uploadedBy) ?? null,
    createdAt: a.createdAt.toISOString(),
    url: `${o.base}/attachments/${a.id}`,
  }));
}

// The one decision reason Forge once wrote itself, before nothing verified an item by itself
// (Feedback triage r16), stored as its English: read back to its key on the rows that carry it, so a
// reader in another language gets its own words. Nothing writes it now.
const AUTO_VERIFIED = /^Verified automatically after (\d+) days with no reply$/;

/** A stored decision reason as said: Forge's own by its key, a person's or an agent's carried as written. */
export function decisionReasonSaid(
  reason: string | null,
  agency: 'human' | 'agent' | 'system',
): Said | null {
  if (reason === null) return null;
  const auto = agency === 'system' ? AUTO_VERIFIED.exec(reason) : null;
  return auto ? say('feedback.notice.autoVerified', { n: Number(auto[1]) }) : verbatim(reason);
}

/** The confirmation of the fix, read off the item's last verified decision: who and when, or Forge's own. */
function verifiedViewOf(
  row: Row,
  decisions: readonly (typeof feedbackDecisions.$inferSelect)[],
  names: Map<string, string>,
  withhold: boolean,
): FeedbackVerifiedView | null {
  if (row.status !== 'verified') return null;
  const d = [...decisions].reverse().find((x) => x.decision === 'verified');
  if (!d) return null;
  return {
    at: d.decidedAt.toISOString(),
    how: d.decidedAgency === 'system' ? 'automatic' : 'person',
    by: d.decidedBy,
    byName: d.decidedBy ? (names.get(d.decidedBy) ?? null) : null,
    byReporter: d.decidedBy === row.reportedBy,
    reason: withhold ? null : d.reason,
    says: { reason: withhold ? null : decisionReasonSaid(d.reason, d.decidedAgency) },
  };
}

/**
 * The reason the decline holding an item `declined` wrote for its reporter (ISS-1412): the reason of
 * its own last declined decision, or, for a duplicate reading its root's phase, the root's, which every
 * reporter merged into the root was told. Declined is terminal, so the last one is the one standing;
 * null in every other phase. Only the decision's reason is read: no note, message, decider or route.
 */
async function declineReasonOf(row: Row, phase: FeedbackPhase): Promise<string | null> {
  if (phase !== 'declined') return null;
  const decidedOn = row.status === 'declined' ? row.id : row.duplicateOf;
  if (decidedOn === null) {
    throw new Error(
      `${feedbackKey(row.fbSeq)} reads declined, and neither it nor a root is declined`,
    );
  }
  const [d] = await db
    .select({ reason: feedbackDecisions.reason })
    .from(feedbackDecisions)
    .where(
      and(eq(feedbackDecisions.feedbackId, decidedOn), eq(feedbackDecisions.decision, 'declined')),
    )
    .orderBy(desc(feedbackDecisions.decidedAt))
    .limit(1);
  if (!d) {
    throw new Error(`${feedbackKey(row.fbSeq)} reads declined, and no declined decision holds it`);
  }
  return d.reason;
}

/**
 * One item as `viewer` reads it, by the reader the project's feedback page reads it with, for a door
 * that settled who may read the item itself: a product's server key, on an item its product filed
 * (`server-key-door.ts`, ISS-1287). No `project.read` floor, so no other caller takes it. Beside the
 * summary, the reason its decline wrote for its reporter (ISS-1412), withheld as every decision reason
 * is from an agent where the project's data policy keeps the item's text in, and then `declineReasonWithheld`
 * says so by name on a declined item (ISS-1464), so that null is never read as no reason.
 */
export async function filedReadOf(
  viewer: FeedbackActor,
  row: Row,
): Promise<{
  summary: FeedbackSummary;
  declineReason: string | null;
  declineReasonWithheld: boolean;
}> {
  const [level, linked, can] = await Promise.all([
    dataPolicyOf(row.projectId),
    linkedOf(row.projectId, [row]),
    viewerCanIn(viewer, row.projectId),
  ]);
  const { withhold } = feedbackEgress(level, viewer.agency, {});
  const summary = summaryOf(row, linked, viewer, withhold, can);
  const declineReason = withhold ? null : await declineReasonOf(row, summary.phase);
  // null alone cannot say whether a declined item has no reason or the data policy keeps it in (ISS-1464)
  const declineReasonWithheld = withhold && summary.phase === 'declined';
  return { summary, declineReason, declineReasonWithheld };
}

export async function detailAs(
  viewer: FeedbackActor,
  projectId: string,
  ref: string,
  door: ReadDoor = {},
): Promise<FeedbackView> {
  await requireDeclaredOn(projectId, viewer.userId, 'project.read');
  const row = await rowIn(db, projectId, ref);
  const [
    level,
    facts,
    linked,
    decisions,
    attachments,
    questions,
    pointing,
    [open],
    reporters,
    messages,
    mergedAttachments,
    occurrences,
    routeAsks,
  ] = await Promise.all([
    dataPolicyOf(projectId),
    // the master's grant read in, so `can` says what its doors take (REQ-79 r6 BC-11)
    masterFactsOf(viewer.userId, projectId, viewer.agency),
    linkedOf(projectId, [row]),
    db
      .select()
      .from(feedbackDecisions)
      .where(eq(feedbackDecisions.feedbackId, row.id))
      .orderBy(asc(feedbackDecisions.decidedAt)),
    db
      .select()
      .from(feedbackAttachments)
      .where(eq(feedbackAttachments.feedbackId, row.id))
      .orderBy(asc(feedbackAttachments.createdAt)),
    questionsOnFeedback(db, row.id),
    duplicateKeysOf(db, row.id),
    db
      .select({ n: count() })
      .from(suggestions)
      .where(and(eq(suggestions.feedbackId, row.id), eq(suggestions.status, 'proposed'))),
    reportersOf(db, row),
    db
      .select()
      .from(feedbackMessages)
      .where(eq(feedbackMessages.feedbackId, row.id))
      .orderBy(asc(feedbackMessages.createdAt)),
    // the evidence of the duplicates merged into this item, read through: each stays on its own record
    db
      .select({ a: feedbackAttachments, seq: feedback.fbSeq })
      .from(feedbackAttachments)
      .innerJoin(feedback, eq(feedback.id, feedbackAttachments.feedbackId))
      .where(eq(feedback.duplicateOf, row.id))
      .orderBy(asc(feedbackAttachments.createdAt)),
    occurrencesOf(row),
    // who routes the item: the project's approvals.triage (ISS-639)
    routeAsksOf(projectId),
  ]);
  const { withhold, shown } = feedbackEgress(level, viewer.agency, door);
  const summary = summaryOf(row, linked, viewer, withhold, viewerCanOf(facts, routeAsks));
  const phase = summary.phase;
  const approver = holds(facts, 'feedback.approve');
  // an internal note is for project members, and not for the reporter it may be about unless they triage
  const canSeeNotes =
    holds(facts, 'project.write') && (approver || !reporters.some((r) => r.id === viewer.userId));
  const shownMessages = messages.filter((m) => m.audience !== 'internal' || canSeeNotes);
  const deciders = await userNames([
    ...decisions.map((d) => d.decidedBy),
    ...reporters.map((r) => r.id),
    ...shownMessages.flatMap((m) => [m.sentBy, ...m.recipients]),
    ...attachments.map((a) => a.uploadedBy),
    ...mergedAttachments.map((m) => m.a.uploadedBy),
  ]);
  const products = await productsOfAccounts(reporters.map((r) => r.id));
  const acceptReasons = await acceptReasonsOf(decisions.map((d) => d.fromSuggestionId));
  // the clarification shown to the reporter; the steward's questions about the item are not one
  const q = shownClarification(questions.filter((x) => x.clarification));
  const root = row.duplicateOf ? linked.roots.get(row.duplicateOf) : undefined;
  const shipNotice = await shipNoticeOf(projectId, {
    id: row.id,
    route: row.route,
    phase,
    reporterAgency: row.reporterAgency,
  });
  return shown<FeedbackView>(
    {
      ...summary,
      verified: verifiedViewOf(row, decisions, deciders, withhold),
      confirmWait: (await confirmWaitsOf([row.id], withhold)).get(row.id) ?? null,
      confirmWaitMet: confirmWaitMetOf(row, withhold),
      recordCheck: (() => {
        const at = recordCheckOf(row, phase, linked.verifyWindowDays);
        return at ? { at: at.toISOString(), windowDays: linked.verifyWindowDays } : null;
      })(),
      verifyHeld: (() => {
        const held = verifyHeldOf(row, phase);
        return held ? { at: held.at.toISOString(), why: held.why } : null;
      })(),
      body: withhold ? null : row.body,
      whereSeen: withhold ? null : row.whereSeen,
      duplicateOf: root ? feedbackKey(root.fbSeq) : null,
      duplicates: pointing,
      decisions: decisions.map(
        (d): FeedbackDecisionView => ({
          id: d.id,
          decision: d.decision,
          route: d.route,
          carrier: d.carrier,
          reason: withhold ? null : d.reason,
          decidedBy: d.decidedBy,
          decidedByName: d.decidedBy ? (deciders.get(d.decidedBy) ?? null) : null,
          decidedAgency: d.decidedAgency,
          decidedAt: d.decidedAt.toISOString(),
          fromSuggestionId: d.fromSuggestionId,
          acceptReason:
            withhold || !d.fromSuggestionId
              ? null
              : (acceptReasons.get(d.fromSuggestionId) ?? null),
          inReplyTo: d.inReplyTo,
          says: { reason: withhold ? null : decisionReasonSaid(d.reason, d.decidedAgency) },
        }),
      ),
      attachments: attachmentViewsOf(
        [
          ...attachments.map((a) => ({ a, from: null })),
          ...mergedAttachments.map((m) => ({ a: m.a, from: feedbackKey(m.seq) })),
        ],
        {
          names: deciders,
          withhold,
          base: `/api/projects/${projectId}/feedback/${feedbackKey(row.fbSeq)}`,
        },
      ),
      reporters: reporters.map((r) => ({
        id: r.id,
        name: deciders.get(r.id) ?? null,
        agency: r.agency,
        from: r.from,
        product: products.get(r.id) ?? null,
      })),
      occurrences: withhold ? occurrences.map((o) => ({ ...o, said: null })) : occurrences,
      messages: messageViewsOf(shownMessages, deciders, withhold),
      clarification: clarificationViewOf(q, withhold),
      questions: questionViewsOf(questions, withhold),
      openSuggestions: open?.n ?? 0,
      shipNotice,
      shipEvidence: withhold ? null : await shipEvidenceOfShipped(projectId, row.id, phase),
      can: {
        ...canOf({
          facts,
          routeAsks,
          row,
          phase,
          userId: viewer.userId,
          canSeeNotes,
        }),
        // the reporter sends the recommended answer or their own words to the shown question (ISS-695)
        answerClarification:
          q?.status === 'open' && viewer.userId === row.reportedBy && holds(facts, 'project.write'),
        tellShipped:
          approver &&
          shipNotice?.state === 'not_told' &&
          reporters.some((r) => r.agency === 'human'),
      },
      sensitive: level !== 'off',
    },
    feedbackKey(row.fbSeq),
  );
}
