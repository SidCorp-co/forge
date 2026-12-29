// What a member decided in a room, kept with a stable key (ISS-1885, REQ-128, roto 2026-12-18): tungdd
// chose 1b, and a judge planned to put the default back to him with the opposite recommendation. A
// decision is recorded once on the feedback or issue it is about (key, value, who, the room message),
// and the issues that feedback became read it: the plan, the build and the judge place its current
// value beside the spec, and a spec that disagrees yields to the recorded answer. Insert-only: a
// reconsideration names the row it supersedes and what changed, and until then the old value stands.
// Core records and reads; it writes none of the words.

import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { feedbackRouteIssues } from '../db/schema-feedback.js';
import { organizationMembers, projectMembers } from '../db/schema-permissions.js';
import { projects } from '../db/schema-projects.js';
import { agentQuestions } from '../db/schema-questions.js';
import { supportRoomDecisions } from '../db/schema-support-decisions.js';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import { requirementIdIn } from '../requirements/index.js';
import { type Target, targetOf } from './carry-files.js';
import { writerRefusal } from './decision-writer.js';
import { isDeclaredDecider } from './deciders.js';
import { no, type Outcome } from './outcome.js';

export interface RoomDecisionRequest {
  /** The item the decision is about; left out only for a question that stands on no item (FB-1224). */
  attachTo?: string | undefined;
  key: string;
  value: string;
  by: string;
  /** The room message that carries the answer, as `rid/messageId`. */
  message?: string | undefined;
  /** The question this decision answers: what lets an answer cite it for that question (ISS-1985). */
  question?: string | undefined;
  /** The held row this one replaces; with `changed`, the only way to give a held key another value. */
  supersedes?: string | undefined;
  changed?: string | undefined;
}

export interface RoomDecision {
  id: string;
  /** Whether the row is on the feedback the member's message was filed as, or on the issue itself. */
  on: 'feedback' | 'issue' | 'question';
  key: string;
  value: string;
  by: string;
  message: string | null;
  question: string | null;
  at: string;
  /** True for the value that stands now; a superseded one stays in the record. */
  current: boolean;
  supersedes: string | null;
  changed: string | null;
}

type Row = typeof supportRoomDecisions.$inferSelect;

const view = (r: Row, superseded: Set<string>): RoomDecision => ({
  id: r.id,
  on: r.issueId ? 'issue' : r.feedbackId ? 'feedback' : 'question',
  key: r.key,
  value: r.value,
  by: r.decidedBy,
  message: r.messageRef,
  question: r.questionId,
  at: r.createdAt.toISOString(),
  current: !superseded.has(r.id),
  supersedes: r.supersedesId,
  changed: r.changed,
});

type Held = Target | { kind: 'requirement'; id: string; key: string };

/** The item attachTo names: an FB-n, an ISS-n, or a REQ-n a question stands on (FB-1210). */
async function heldTargetOf(projectId: string, attachTo: string): Promise<Outcome<Held>> {
  const key = attachTo.trim();
  if (!/^REQ-\d+$/i.test(key)) return targetOf(projectId, attachTo);
  const id = await requirementIdIn(db, projectId, key.toUpperCase());
  return id
    ? { ok: true, value: { kind: 'requirement', id, key: key.toUpperCase() } }
    : no(
        'SUPPORT_FILE_TARGET_UNKNOWN',
        '/attachTo',
        `this project holds no requirement ${key}; name a feedback (FB-n), an issue (ISS-n) or a requirement (REQ-n) of this project`,
      );
}

const onItem = (t: Held) =>
  t.kind === 'feedback'
    ? eq(supportRoomDecisions.feedbackId, t.id)
    : t.kind === 'issue'
      ? eq(supportRoomDecisions.issueId, t.id)
      : eq(supportRoomDecisions.requirementId, t.id);

/** Records a decision. Refused by name where the key already holds another value and the call names no superseded row and no change. */
export async function recordRoomDecision(
  actor: { userId: string; projectId: string },
  input: RoomDecisionRequest,
): Promise<Outcome<{ decision: RoomDecision; already?: true }>> {
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(actor.projectId));
  const target = input.attachTo ? await heldTargetOf(actor.projectId, input.attachTo) : null;
  if (target && !target.ok) return target;
  const t = target?.value ?? null;
  if (!t && !input.question) {
    return no(
      'SUPPORT_DECISION_TARGET_MISSING',
      '/attachTo',
      'name what the decision is about: `attachTo` an FB-n, ISS-n or REQ-n, or, for a question that stands on none of them, `question` alone. Nothing was recorded.',
    );
  }
  if (input.question) {
    const [q] = await db
      .select({
        id: agentQuestions.id,
        issueId: agentQuestions.issueId,
        feedbackId: agentQuestions.feedbackId,
        requirementId: agentQuestions.requirementId,
        about: agentQuestions.about,
      })
      .from(agentQuestions)
      .where(
        and(eq(agentQuestions.id, input.question), eq(agentQuestions.projectId, actor.projectId)),
      )
      .limit(1);
    if (!q) {
      return no(
        'SUPPORT_DECISION_QUESTION_UNKNOWN',
        '/question',
        `\`question\` ${input.question} is no question of this project: send the id of the question the member's answer settles (\`GET /api/projects/:id/questions\` lists them), or leave it out for a decision no question cites. Nothing was recorded.`,
      );
    }
    if (
      !t &&
      (q.issueId ||
        q.feedbackId ||
        q.requirementId ||
        q.about?.kind === 'feedback' ||
        q.about?.kind === 'requirement')
    ) {
      return no(
        'SUPPORT_DECISION_QUESTION_HAS_ITEM',
        '/attachTo',
        `question ${input.question} stands on an issue, feedback or requirement: record the decision with \`attachTo\` naming it (ISS-n, FB-n or REQ-n); only a question that stands on none is recorded with \`question\` alone. Nothing was recorded.`,
      );
    }
  }
  const held = await db
    .select()
    .from(supportRoomDecisions)
    .where(
      and(
        t
          ? onItem(t)
          : and(
              eq(supportRoomDecisions.questionId, input.question as string),
              isNull(supportRoomDecisions.issueId),
              isNull(supportRoomDecisions.feedbackId),
              isNull(supportRoomDecisions.requirementId),
            ),
        eq(supportRoomDecisions.key, input.key),
      ),
    )
    .orderBy(asc(supportRoomDecisions.createdAt));
  const superseded = new Set(held.map((h) => h.supersedesId).filter((x): x is string => !!x));
  const current = held.filter((h) => !superseded.has(h.id)).at(-1);
  if (current) {
    if (current.value === input.value && !input.supersedes) {
      return { ok: true, value: { decision: view(current, superseded), already: true } };
    }
    if (input.supersedes !== current.id || !input.changed) {
      return no(
        'SUPPORT_DECISION_KEY_HELD',
        '/key',
        `${t?.key ?? `question ${input.question}`} already holds "${input.key}" = "${current.value}" (decided by ${current.decidedBy}, row ${current.id}). Where the person reconsidered, name that row in \`supersedes\` and say in \`changed\` what changed; otherwise apply the recorded answer and do not ask again. Nothing was recorded.`,
      );
    }
  } else if (input.supersedes) {
    return no(
      'SUPPORT_DECISION_KEY_HELD',
      '/supersedes',
      `${t?.key ?? `question ${input.question}`} holds no value for "${input.key}" to supersede: record the decision without \`supersedes\`. Nothing was recorded.`,
    );
  }
  const [row] = await db
    .insert(supportRoomDecisions)
    .values({
      projectId: actor.projectId,
      feedbackId: t?.kind === 'feedback' ? t.id : null,
      issueId: t?.kind === 'issue' ? t.id : null,
      requirementId: t?.kind === 'requirement' ? t.id : null,
      key: input.key,
      value: input.value,
      decidedBy: input.by,
      messageRef: input.message ?? null,
      questionId: input.question ?? null,
      supersedesId: input.supersedes ?? null,
      changed: input.changed ?? null,
      recordedBy: actor.userId,
    })
    .returning();
  if (!row)
    throw new Error(`the decision ${input.key} on ${t?.key ?? 'a question'} was not recorded`);
  return { ok: true, value: { decision: view(row, new Set()) } };
}

/** The decisions recorded for a target (the read behind `roomDecisionsOf`, and the push a voiced master is woken with). */
export async function decisionsOfTarget(t: Target): Promise<RoomDecision[]> {
  return (await decisionsOfTargets([t])).get(t.id) ?? [];
}

export async function decisionsOfTargets(
  targets: readonly Target[],
): Promise<Map<string, RoomDecision[]>> {
  const out = new Map<string, RoomDecision[]>();
  if (targets.length === 0) return out;
  const issueIds = [...new Set(targets.filter((t) => t.kind === 'issue').map((t) => t.id))];
  const routed = issueIds.length
    ? await db
        .select({ id: feedbackRouteIssues.feedbackId, issueId: feedbackRouteIssues.issueId })
        .from(feedbackRouteIssues)
        .where(inArray(feedbackRouteIssues.issueId, issueIds))
    : [];
  const feedbackOf = (t: Target) =>
    t.kind === 'feedback' ? [t.id] : routed.filter((r) => r.issueId === t.id).map((r) => r.id);
  const feedbackIds = [...new Set(targets.flatMap(feedbackOf))];
  const rows = await db
    .select()
    .from(supportRoomDecisions)
    .where(
      or(
        issueIds.length ? inArray(supportRoomDecisions.issueId, issueIds) : undefined,
        feedbackIds.length ? inArray(supportRoomDecisions.feedbackId, feedbackIds) : undefined,
      ),
    )
    .orderBy(asc(supportRoomDecisions.createdAt));
  for (const t of targets) {
    const fb = new Set(feedbackOf(t));
    const own = rows.filter(
      (r) =>
        (t.kind === 'issue' && r.issueId === t.id) ||
        (r.feedbackId !== null && fb.has(r.feedbackId)),
    );
    const superseded = new Set(own.map((r) => r.supersedesId).filter((x): x is string => !!x));
    out.set(
      t.id,
      own.map((r) => view(r, superseded)),
    );
  }
  return out;
}

/**
 * Every decision recorded for an item, oldest first; for an issue, those of the feedback routed to it
 * as well, so a builder or a judge of ISS-n reads what the member said at FB-n.
 */
export async function roomDecisionsOf(
  actor: { userId: string; projectId: string },
  attachTo: string,
): Promise<Outcome<{ item: string; decisions: RoomDecision[] }>> {
  await requireCan(actorFor(actor.userId), 'project.read', projectResource(actor.projectId));
  const target = await heldTargetOf(actor.projectId, attachTo);
  if (!target.ok) return target;
  const t = target.value;
  if (t.kind === 'requirement') {
    const held = await db
      .select()
      .from(supportRoomDecisions)
      .where(eq(supportRoomDecisions.requirementId, t.id))
      .orderBy(asc(supportRoomDecisions.createdAt));
    const replaced = new Set(held.map((r) => r.supersedesId).filter((x): x is string => !!x));
    return { ok: true, value: { item: t.key, decisions: held.map((r) => view(r, replaced)) } };
  }
  return { ok: true, value: { item: t.key, decisions: await decisionsOfTarget(t) } };
}

/** The decisions recorded against one question alone (a question that stands on no item has no `attachTo` to list them by). */
export async function roomDecisionsOfQuestion(
  actor: { userId: string; projectId: string },
  questionId: string,
): Promise<Outcome<{ item: string; decisions: RoomDecision[] }>> {
  await requireCan(actorFor(actor.userId), 'project.read', projectResource(actor.projectId));
  const [q] = await db
    .select({ id: agentQuestions.id })
    .from(agentQuestions)
    .where(and(eq(agentQuestions.id, questionId), eq(agentQuestions.projectId, actor.projectId)))
    .limit(1);
  if (!q) {
    return no(
      'SUPPORT_DECISION_QUESTION_UNKNOWN',
      '/question',
      `\`question\` ${questionId} is no question of this project (\`GET /api/projects/:id/questions\` lists them). Nothing was listed.`,
    );
  }
  const held = await db
    .select()
    .from(supportRoomDecisions)
    .where(
      and(
        eq(supportRoomDecisions.projectId, actor.projectId),
        eq(supportRoomDecisions.questionId, questionId),
      ),
    )
    .orderBy(asc(supportRoomDecisions.createdAt));
  const replaced = new Set(held.map((r) => r.supersedesId).filter((x): x is string => !!x));
  return {
    ok: true,
    value: { item: `question ${questionId}`, decisions: held.map((r) => view(r, replaced)) },
  };
}

/** A recorded decision as a question's answer cites it, or why it cannot be cited here. */
export type CitedDecision =
  | { ok: true; decision: RoomDecision }
  | {
      ok: false;
      why: 'unknown' | 'elsewhere' | 'superseded' | 'not_person' | 'not_about';
      decision?: RoomDecision;
      /** For `not_person`: who may answer, and the step that settles it (`decision-writer.ts`). */
      settles?: string;
    };

/**
 * The decision `decisionId` read for a question's answer (ISS-1985): one of this project, recorded on the
 * item the question stands on (its issue, or its feedback, or the feedback routed to its issue), the
 * value that still stands, and decided by a person by its `by` or by the writer of its room message
 * (ISS-2375). Where it is none of those it names which, so the refusal can say so.
 */
export async function citedRoomDecision(
  projectId: string,
  decisionId: string,
  on: {
    questionId: string;
    issueId: string | null;
    feedbackIds: readonly string[];
    requirementIds?: readonly string[];
    /** The person the question is put to, whose linked chat accounts settle it. */
    askedOf?: string | null;
  },
): Promise<CitedDecision> {
  const [row] = await db
    .select()
    .from(supportRoomDecisions)
    .where(
      and(eq(supportRoomDecisions.id, decisionId), eq(supportRoomDecisions.projectId, projectId)),
    )
    .limit(1);
  if (!row) return { ok: false, why: 'unknown' };
  const [replaced] = await db
    .select({ id: supportRoomDecisions.id })
    .from(supportRoomDecisions)
    .where(eq(supportRoomDecisions.supersedesId, row.id))
    .limit(1);
  const shown = view(row, new Set(replaced ? [row.id] : []));
  const routed =
    row.feedbackId && on.issueId
      ? await db
          .select({ id: feedbackRouteIssues.feedbackId })
          .from(feedbackRouteIssues)
          .where(
            and(
              eq(feedbackRouteIssues.issueId, on.issueId),
              eq(feedbackRouteIssues.feedbackId, row.feedbackId),
            ),
          )
          .limit(1)
      : [];
  const here =
    (row.issueId !== null && row.issueId === on.issueId) ||
    (row.feedbackId !== null && on.feedbackIds.includes(row.feedbackId)) ||
    (row.requirementId !== null && (on.requirementIds ?? []).includes(row.requirementId)) ||
    (row.issueId === null &&
      row.feedbackId === null &&
      row.requirementId === null &&
      row.questionId === on.questionId) ||
    routed.length > 0;
  if (!here) return { ok: false, why: 'elsewhere', decision: shown };
  if (replaced) return { ok: false, why: 'superseded', decision: shown };
  if (!(await decidedByPerson(projectId, row.decidedBy))) {
    const settles = await writerRefusal(projectId, shown, on.askedOf ?? null);
    if (settles) return { ok: false, why: 'not_person', decision: shown, settles };
  }
  if (row.questionId !== on.questionId) return { ok: false, why: 'not_about', decision: shown };
  return { ok: true, decision: shown };
}

/**
 * Whether `name` is a person of the project (ISS-1985, ISS-2020): a human account (`users.kind` human)
 * that is a member of the project's organisation or of the project, in any role, found by its user id,
 * its org handle, its display name, its email or the email's local part; or a decider a ruling of the
 * project declares by that name. An agent or service account, and a name no member bears, is no one.
 */
async function decidedByPerson(projectId: string, name: string): Promise<boolean> {
  // a display name is null until typed (ISS-1003): the name a decision is recorded under is as often the
  // account's id, handle, email or the part of it before the `@`
  const who = name.trim().toLowerCase();
  const asId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(who);
  const [project] = await db
    .select({ orgId: projects.orgId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) return false;
  const [member] = await db
    .select({ id: users.id })
    .from(users)
    .leftJoin(
      organizationMembers,
      and(eq(organizationMembers.userId, users.id), eq(organizationMembers.orgId, project.orgId)),
    )
    .leftJoin(
      projectMembers,
      and(eq(projectMembers.userId, users.id), eq(projectMembers.projectId, projectId)),
    )
    .where(
      and(
        eq(users.kind, 'human'),
        or(isNotNull(organizationMembers.userId), isNotNull(projectMembers.userId)),
        or(
          asId ? eq(users.id, who) : undefined,
          sql`lower(${users.displayName}) = ${who}`,
          sql`lower(${users.email}) = ${who}`,
          sql`lower(split_part(${users.email}, '@', 1)) = ${who}`,
          sql`lower(${organizationMembers.handle}) = ${who}`,
        ),
      ),
    )
    .limit(1);
  return !!member || (await isDeclaredDecider(projectId, { label: name }));
}
