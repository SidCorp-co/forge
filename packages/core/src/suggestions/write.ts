/**
 * What every suggestion write shares: one transaction whose refusals roll it back, the lock on the
 * target, the decision record on an issue, and the answer read back after the commit.
 */

import {
  SUGGESTION_PAYLOADS,
  type SuggestionResponse,
  type SuggestionView,
} from '@forge/contracts/suggestions';
import { eq } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { suggestions } from '../db/schema-suggestions.js';
import { lockFeedback, rowIn, triagedSince, unchangedTriageRefusal } from '../feedback/index.js';
import { writeCoreRecord } from '../issues/index.js';
import { lockXact } from '../lib/advisory-lock.js';
import { type Refusal, RefusalError } from '../lib/refusal.js';
import { emitEvent } from '../outbox/index.js';
import { lockRequirements } from '../requirements/index.js';
import type { Effect } from './effects.js';
import {
  openBaseOf,
  type Row,
  type SuggestionActor,
  type SuggestionTarget,
  viewOf,
} from './read.js';
import { baseStaleRefusal } from './rules.js';

export type SuggestionOutcome =
  | {
      ok: true;
      suggestion: SuggestionView;
      effect?: Effect;
      created?: boolean;
      acceptRefused?: SuggestionResponse['acceptRefused'];
      warnings?: SuggestionResponse['warnings'];
    }
  | { ok: false; refusals: Refusal[] };

/** Runs `body` in a transaction; refusals it returns or throws roll everything back and come out. */
export async function inTx(
  body: (tx: Tx) => Promise<Refusal[] | null | undefined>,
): Promise<Refusal[] | null> {
  try {
    return await db.transaction(async (tx) => {
      const refusals = await body(tx);
      if (refusals?.length) throw new RefusalError(refusals, 'SUGGESTION_REFUSED');
      return null;
    });
  } catch (err) {
    if (err instanceof RefusalError) return [...err.refusals];
    throw err;
  }
}

/** Serialises every write on one target: a requirement's under its project's requirement lock, a feedback item's under its feedback lock. */
export async function lockTarget(tx: Tx, projectId: string, t: SuggestionTarget) {
  if (t.type === 'requirement') return lockRequirements(tx, projectId);
  if (t.type === 'feedback') return lockFeedback(tx, projectId);
  await lockXact(tx, 'suggestions', t.id);
}

export async function answer(
  id: string,
  extra: { effect?: Effect; created?: boolean; warnings?: SuggestionResponse['warnings'] } = {},
) {
  const [row] = await db.select().from(suggestions).where(eq(suggestions.id, id));
  if (!row) throw new Error(`suggestions: ${id} vanished after its write`);
  return { ok: true as const, suggestion: viewOf(row), ...extra };
}

// A decision on an issue's suggestion is a typed record event (ISS-56) in the decision's own
// transaction; a requirement has no event stream yet (activity_log is keyed by issue), so there the
// row's status, decided_by, decided_at and reason are the record
export async function recordDecision(
  tx: Tx,
  row: Row,
  actor: SuggestionActor,
  outcome: string,
  reason?: string | null,
) {
  // a suggestion decided moves no evented state, so it reports itself to the workspace's Activity (ISS-1053)
  await emitEvent(tx, 'decision.settled', {
    projectId: row.projectId,
    act:
      outcome === 'accepted'
        ? 'suggestion.accept'
        : outcome === 'rejected'
          ? 'suggestion.reject'
          : 'suggestion.withdraw',
    subject: row.id,
  });
  if (!row.issueId) return;
  await writeCoreRecord(tx, {
    issueId: row.issueId,
    actor: { type: 'user', id: actor.userId, agency: actor.agency },
    kind: 'decision',
    fields: [
      { key: 'lead', value: `${row.kind} suggestion ${outcome}` },
      { key: 'suggestion', value: row.id },
      { key: 'outcome', value: outcome },
      ...(reason ? [{ key: 'reason', value: reason }] : []),
    ],
  });
}

/** A suggestion's base names a revision the target has moved past: the refusal names both. */
export async function movedBaseIn(tx: Tx, row: Row, target: SuggestionTarget, head: number | null) {
  if (target.type === 'feedback' && row.kind === 'feedback_triage') {
    return (await triagedAfter(tx, row, target.id)) ?? (await unchangedFor(tx, row, target.id));
  }
  if (target.type !== 'requirement' && target.type !== 'workflow') return null;
  return baseStaleRefusal(row.baseRevision, head, await openBaseOf(tx, row.kind, target));
}

/**
 * A triage proposal made before another act triaged or declined the item is stale (ISS-832): the
 * accept would route the item a second time. The write retires such proposals as it happens; this
 * catches the ones already standing.
 */
async function triagedAfter(tx: Tx, row: Row, feedbackId: string) {
  const since = await triagedSince(tx, feedbackId, row.createdAt);
  if (!since) return null;
  const how = since.decision === 'declined' ? 'declined' : `triaged as ${since.route}`;
  return {
    code: 'SUGGESTION_BASE_STALE',
    path: '/target',
    detail: `${since.key} was ${how} at ${since.at.toISOString()}, after this suggestion was made; it is stale. Read the item and propose again only if a different route is wanted.`,
  };
}

/**
 * A triage proposal naming the route and carriers its item already stands on is stale (ISS-833):
 * its accept would write a third identical decision and move the item's standing `since`.
 */
async function unchangedFor(tx: Tx, row: Row, feedbackId: string) {
  // a payload that no longer parses is the effect's to refuse by name (SUGGESTION_PAYLOAD_INVALID)
  const triage = SUGGESTION_PAYLOADS.feedback_triage.schema.safeParse(row.payload);
  if (!triage.success) return null;
  const item = await rowIn(tx, row.projectId, feedbackId);
  const unchanged = await unchangedTriageRefusal(tx, item, triage.data);
  if (!unchanged) return null;
  return {
    code: 'SUGGESTION_BASE_STALE',
    path: '/target',
    detail: `${unchanged.detail} The suggestion is stale.`,
  };
}
