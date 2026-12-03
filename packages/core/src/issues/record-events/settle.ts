// Settling a decision by a recorded act (ISS-1538): a decision whose `until` is a condition holds the
// issue until somebody records that the condition was met, or that the decision no longer stands.
// The act is the decision's withdrawal record (`withdraw.ts:writeWithdrawal`) carrying an `outcome`
// (`settled` or `withdrawn`), why, and the verdict, record or commit that met it, so every read that
// leaves a withdrawn decision out (`withdrawn.ts:notWithdrawnSql`) leaves a settled one out too, and
// the decision itself is never deleted. Who may: the decision's author, a project admin, or a judge
// who recorded a verdict on the issue. A date-only `until` lapses by itself and needs none of this.

import type {
  DecisionSettleOutcome,
  RecordEventRefusalCode,
  SettleDecisionRequest,
} from '@forge/contracts/record-events';
import { and, eq, or } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { activityLog } from '../../db/schema-activity.js';
import { criterionVerdicts } from '../../db/schema-issue-criteria.js';
import { RefusalError, refuser } from '../../lib/refusal.js';
import { actorFor, can, projectResource } from '../../permissions/index.js';
import type { Actor } from '../activity.js';
import { type RecordEvent, recordEventOn } from './store.js';
import { alreadyWithdrawn, sameWriter, writeWithdrawal } from './withdraw.js';
import { withdrawalsOn } from './withdrawn.js';

const refuse = refuser<RecordEventRefusalCode>('EVENT_REFUSED');

export interface SettleInput {
  readonly projectId: string;
  readonly issueId: string;
  readonly issueKey: string;
  readonly eventId: string;
  readonly request: SettleDecisionRequest;
  readonly actor: Actor;
  readonly userId: string;
}

const SETTLE_DOOR = (issueId: string, eventId: string) =>
  `POST /api/issues/${issueId}/events/${eventId}/settle`;

/** True of a caller who recorded a verdict on this issue: the judge whose verdict can meet a condition. */
async function judgedIssue(input: SettleInput): Promise<boolean> {
  const [hit] = await db
    .select({ id: criterionVerdicts.id })
    .from(criterionVerdicts)
    .where(
      and(
        eq(criterionVerdicts.issueId, input.issueId),
        or(
          eq(criterionVerdicts.authorUserId, input.userId),
          input.actor.type === 'device'
            ? eq(criterionVerdicts.authorDeviceId, input.actor.id)
            : undefined,
        ),
      ),
    )
    .limit(1);
  return hit !== undefined;
}

/** The references the act names must be this issue's own: refused by name where one is not. */
async function assertMetBy(input: SettleInput): Promise<{ key: string; value: string }[]> {
  const { verdict, event, commit } = input.request.metBy ?? {};
  const out: { key: string; value: string }[] = [];
  if (verdict) {
    const [row] = await db
      .select({ id: criterionVerdicts.id })
      .from(criterionVerdicts)
      .where(and(eq(criterionVerdicts.id, verdict), eq(criterionVerdicts.issueId, input.issueId)));
    if (!row) {
      throw refuse(
        'DECISION_SETTLE_REF_UNKNOWN',
        `${input.issueKey} holds no verdict ${verdict}; \`GET /api/issues/${input.issueId}/verdicts\` lists the ones it holds`,
        '/metBy/verdict',
      );
    }
    out.push({ key: 'met-by-verdict', value: verdict });
  }
  if (event) {
    const [row] = await db
      .select({ id: activityLog.id })
      .from(activityLog)
      .where(and(eq(activityLog.id, event), eq(activityLog.issueId, input.issueId)));
    if (!row) {
      throw refuse(
        'DECISION_SETTLE_REF_UNKNOWN',
        `${input.issueKey} holds no record ${event}; \`GET /api/issues/${input.issueId}/events\` lists the ones it holds`,
        '/metBy/event',
      );
    }
    out.push({ key: 'met-by-event', value: event });
  }
  if (commit) out.push({ key: 'met-by-commit', value: commit });
  return out;
}

async function pendingDecision(input: SettleInput): Promise<RecordEvent> {
  const event = await recordEventOn(input.issueId, input.eventId);
  if (event?.kind !== 'decision') {
    throw refuse(
      'DECISION_NOT_FOUND',
      `${input.issueKey} holds no decision ${input.eventId}${event ? ` (it is a \`${event.kind}\` record)` : ''}; \`GET /api/issues/${input.issueId}/events?kind=decision\` lists the ones it holds`,
      '/eventId',
    );
  }
  const earlier = (await withdrawalsOn(input.issueId)).get(event.id);
  if (earlier) {
    const done = await alreadyWithdrawn(event, input.issueKey, earlier.by, earlier.at);
    throw refuse(
      'DECISION_ALREADY_SETTLED',
      done.refusals[0]?.detail ?? 'already settled',
      '/eventId',
    );
  }
  return event;
}

/**
 * Settle or withdraw one decision: its author, a holder of `project.admin`, or a judge with a verdict
 * on the issue. Returns the record the act wrote.
 */
export async function settleDecision(input: SettleInput): Promise<RecordEvent> {
  const event = await pendingDecision(input);
  const allowed =
    sameWriter(event, input.actor) ||
    (await can(actorFor(input.userId), 'project.admin', projectResource(input.projectId))) ||
    (await judgedIssue(input));
  if (!allowed) {
    throw refuse(
      'DECISION_SETTLE_NOT_ALLOWED',
      `decision ${event.id} on ${input.issueKey} is settled by its author, a project admin, or the judge who recorded a verdict on the issue, and this caller is none of them; ask one of them to \`${SETTLE_DOOR(input.issueId, event.id)}\``,
      '/eventId',
    );
  }
  const outcome: DecisionSettleOutcome = input.request.outcome ?? 'settled';
  const metBy = await assertMetBy(input);
  try {
    return await writeWithdrawal({
      issueId: input.issueId,
      issueKey: input.issueKey,
      event,
      reason: input.request.why,
      actor: input.actor,
      extra: [{ key: 'outcome', value: outcome }, ...metBy],
    });
  } catch (err) {
    if (err instanceof RefusalError && err.refusals[0]?.code === 'EVENT_ALREADY_WITHDRAWN') {
      throw refuse('DECISION_ALREADY_SETTLED', err.refusals[0].detail, '/eventId');
    }
    throw err;
  }
}
