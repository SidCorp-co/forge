/**
 * A later landing of an issue whose mark already stands at an observed commit (ISS-2178): an issue
 * built across several batches lands more than once, and a mark naming the later landing answered
 * `already_merged` and kept the first commit, so the later landing stayed only a claim. A later
 * landing that descends from the marked commit moves the mark forward through the same door, the
 * earlier commit kept on the issue's history; one that does not is refused by name, and nothing is
 * written. A closed issue's landing is replaced by the correction door instead (`merge-correction.ts`).
 */

import type { MergeRefusalCode } from '@forge/contracts/issues';
import type { FileChange } from '@forge/contracts/landing-artifacts';
import type { OutboxActor } from '@forge/contracts/outbox-events';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { issues } from '../db/schema.js';
import { sqlTimestamp } from '../db/sql-timestamp.js';
import { refuser } from '../lib/refusal.js';
import { emitEvent } from '../outbox/index.js';
import { insertActivityRow } from './activity-log.js';
import type { CommitLanding, CommitReading } from './commit-landing.js';
import { commitPlacedOnLanding } from './commit-placement.js';
import {
  CLEAR_THE_MARK,
  type LandingShape,
  markReadPaths,
  wholeCommitRefusal,
} from './landing-evidence.js';
import { recordStampPaths } from './mark-writes.js';
import type { MergeRecord } from './merge-record.js';

const refuse = refuser<MergeRefusalCode>('MERGE_MARK_REFUSED');

/** The activity a forward writes on the issue whose mark it moved. */
export const MERGE_FORWARDED = 'issue.mergeForwarded';

/** A mark naming another commit than the observed one it stands at, and where that commit stands. */
export interface LaterLanding {
  held: string;
  named: string;
  placement: Awaited<ReturnType<typeof commitPlacedOnLanding>>;
}

/**
 * Where the commit a mark names stands against the observed commit the issue's mark holds, read
 * before the mark's transaction; null where the mark names no other commit, the issue holds no
 * observed commit, or it is closed.
 */
export async function laterLandingOf(
  args: { op: 'mark' | 'unmark'; commit?: string | undefined; adoptions?: unknown },
  prior: { projectId: string; status: string; mergedCommitSha: string | null },
): Promise<LaterLanding | null> {
  const held = prior.mergedCommitSha?.trim().toLowerCase() ?? '';
  const named = args.commit?.trim().toLowerCase() ?? '';
  if (args.op !== 'mark' || args.adoptions || prior.status === 'closed') return null;
  if (held === '' || named === '' || held.startsWith(named) || named.startsWith(held)) return null;
  const placement = await commitPlacedOnLanding(prior.projectId, held, named);
  return { held, named, placement };
}

/** What a forward wrote over, for the mark's words. */
export interface Forwarded {
  from: string;
  to: string;
}

/**
 * Move the mark to the later landing, or refuse it by name: one not read to descend from the held
 * commit, an abbreviated sha, or one whose descent nobody could read. Null where the named commit is
 * the held one's ancestor, which is no new landing: the stamp answers as it always has.
 */
export async function forwardMark(
  tx: Tx,
  args: { issueId: string; actor: OutboxActor; mergedAt: Date | null; target: string | null },
  later: LaterLanding,
): Promise<{ result: MergeRecord; forwarded: Forwarded } | null> {
  const { held, named, placement } = later;
  if ('placed' in placement && placement.placed && placement.how !== 'holds') return null;
  if ('unread' in placement) {
    throw refuse(
      'MARK_DESCENT_UNREAD',
      `this issue's mark is a merge Forge observed at ${held}, and whether commit ${named} descends from it was not read (${placement.unread}), so the mark was not moved and nothing changed. Mark again once the project's source host or a box holding its checkout can answer, or ${CLEAR_THE_MARK}, then mark again.`,
      '/commit',
    );
  }
  if (!placement.placed) {
    throw refuse(
      'MARK_NOT_DESCENDANT',
      `this issue's mark is a merge Forge observed at ${held}, and commit ${named} does not descend from it (neither holds the other), so it is no later landing of this issue and nothing changed. Name a commit that holds ${held} (\`git merge-base --is-ancestor ${held} <commit>\` exits 0), or ${CLEAR_THE_MARK}, then mark again.`,
      '/commit',
    );
  }
  const partial = wholeCommitRefusal(named);
  if (partial) throw refuse(partial.code, partial.detail, '/commit');
  return { result: await writeForward(tx, args, later), forwarded: { from: held, to: named } };
}

async function writeForward(
  tx: Tx,
  args: { issueId: string; actor: OutboxActor; mergedAt: Date | null; target: string | null },
  later: LaterLanding,
): Promise<MergeRecord> {
  const { issueId, actor } = args;
  const [prior] = await tx
    .select({
      projectId: issues.projectId,
      mergedAt: issues.mergedAt,
      mergedCommitSha: issues.mergedCommitSha,
      mergedHead: issues.mergedHead,
      mergedPaths: issues.mergedPaths,
      mergedTarget: issues.mergedTarget,
    })
    .from(issues)
    .where(eq(issues.id, issueId))
    .for('update')
    .limit(1);
  const [wrote] = await tx
    .update(issues)
    .set({
      mergedCommitSha: later.named,
      mergedAt: args.mergedAt ? sqlTimestamp(args.mergedAt) : sql`now()`,
      mergedHead: null,
      mergedPaths: null,
      ...(args.target ? { mergedTarget: args.target } : {}),
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(issues.id, issueId),
        ne(issues.status, 'closed'),
        sql`lower(${issues.mergedCommitSha}) = ${later.held}`,
      ),
    )
    .returning({
      mergedAt: issues.mergedAt,
      mergedCommitSha: issues.mergedCommitSha,
      mergedLanding: issues.mergedLanding,
      mergedArtifacts: issues.mergedArtifacts,
      mergedTarget: issues.mergedTarget,
    });
  if (!prior || !wrote) {
    throw refuse(
      'MARK_ALREADY_STANDS',
      `this issue's mark moved from ${later.held} while the mark was read, so commit ${later.named} was not recorded and nothing changed. Read the issue and mark again.`,
      '/commit',
    );
  }
  const before = {
    mergedAt: prior.mergedAt,
    mergedCommitSha: prior.mergedCommitSha,
    mergedHead: prior.mergedHead,
    mergedPaths: prior.mergedPaths,
    mergedTarget: prior.mergedTarget,
  };
  const after = {
    mergedAt: wrote.mergedAt,
    mergedCommitSha: wrote.mergedCommitSha,
    mergedHead: null,
    mergedPaths: null,
    mergedTarget: wrote.mergedTarget,
  };
  await insertActivityRow(
    {
      issueId,
      actorType: actor.type,
      actorId: actor.id,
      actorAgency: actor.agency,
      action: MERGE_FORWARDED,
      payload: { from: before, to: { commitSha: later.named, mergedAt: wrote.mergedAt } },
    },
    tx,
  );
  await emitEvent(tx, 'issue.updated', {
    issueId,
    projectId: prior.projectId,
    actor,
    fields: Object.keys(after),
    via: 'mark',
    before,
    after,
  });
  return {
    wrote: true,
    mergedAt: wrote.mergedAt,
    commitSha: wrote.mergedCommitSha,
    landing: wrote.mergedLanding,
    artifacts: wrote.mergedArtifacts,
    target: wrote.mergedTarget,
  };
}

/**
 * The stamp a later landing leaves (`merge-marker.ts:applyMergeMarker`), with the paths a box read at
 * it; null where the named commit is no later landing.
 */
export async function forwardStamp(
  tx: Tx,
  args: {
    issue: { id: string };
    actor: { hookActor: OutboxActor };
    mergedAt?: Date | null;
    target?: string;
    changedPaths?: { commit: string; changes: FileChange[] } | undefined;
  },
  preflight: {
    shape: LandingShape;
    fromRepository: Extract<CommitLanding, { ok: true }> | null;
    reading?: CommitReading | null;
  },
  later: LaterLanding,
) {
  const { fromRepository, shape } = preflight;
  const actor = args.actor.hookActor;
  const at = fromRepository?.committedAt ?? args.mergedAt ?? null;
  const target = args.target ?? null;
  const moved = await forwardMark(
    tx,
    { issueId: args.issue.id, actor, mergedAt: at, target },
    later,
  );
  if (!moved) return null;
  const read = markReadPaths({ shape, commit: later.named, sent: args.changedPaths ?? null });
  if (!read.ok) throw refuse(read.code, read.detail, '/changedPaths');
  if (read.paths) await recordStampPaths(tx, args.issue.id, read.paths, actor);
  return {
    ...moved,
    claimedCommit: null,
    readFrom: fromRepository,
    claimedTarget: target,
    reading: preflight.reading ?? null,
    shape,
  };
}

/** The sentence a forwarded mark's words carry. */
export function forwardedSentence(f: Forwarded): string {
  return `It moved the mark forward from ${f.from}, the earlier landing it descends from, which stays on the issue's history.`;
}
