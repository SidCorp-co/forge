// A failing verdict (or a short on a closed issue, ISS-1989) reopens the issue that owns the work, never a new one (REQ-74 BC-3, REQ-45 BC-2,
// ISS-598). Every door that writes a fail carries it on `verdict.recorded` in its own transaction
// (`criteria/verdict-record.ts:recordVerdict`, and the requirement verdict once for each issue tracing
// the criterion, `requirements/verdicts.ts:routeFail`), and this consumer moves that issue to `reopen`
// where it is past its build: at `awaiting_release` or `closed`. One still being built or parked is
// already somebody's work and is left where it is. A fail the requirement routed past the issue
// (`failed.stays`, ISS-756) is said on it and moves nothing. A move the machine refuses (a running
// release claims the issue, or it is archived) is said on the issue by name, never dropped.

import { ISSUE_RESOLVED_STATUSES } from '@forge/contracts/issue-machine';
import type { VerdictFailed } from '@forge/contracts/outbox-events';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { devices, issues } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { RefusalError } from '../lib/refusal.js';
import { consume } from '../outbox/index.js';
import type { TransitionActor } from './actor-agency.js';
import { transitionIssueStatus } from './apply-transition.js';
import { failedWhat, staysNote } from './fail-wording.js';
import { postIssueNotice } from './ports.js';
import { startStall } from './stalls.js';

type Failed = VerdictFailed & { issueId: string; verdictId: string };

/** The statuses past an issue's build, where a fail sends it back: its work is resolved. */
const PAST_BUILD: ReadonlySet<string> = new Set(ISSUE_RESOLVED_STATUSES);

/** Who recorded the fail moves the issue: its account, else its box, else the issue's author. */
async function actorOf(p: Failed, fallback: string): Promise<TransitionActor> {
  if (p.authorUserId) return { type: 'user', id: p.authorUserId, agency: p.agency };
  if (p.authorDeviceId) {
    const [d] = await db
      .select({ ownerId: devices.ownerId })
      .from(devices)
      .where(eq(devices.id, p.authorDeviceId))
      .limit(1);
    if (d) return { type: 'device', id: p.authorDeviceId, ownerId: d.ownerId };
  }
  return { type: 'user', id: fallback, agency: p.agency };
}

/** Send the issue a fail names back to `reopen`, or say on it why it stays. */
export async function reopenOnFail(p: Failed): Promise<void> {
  const [row] = await db
    .select({
      id: issues.id,
      projectId: issues.projectId,
      status: issues.status,
      reopenCount: issues.reopenCount,
      createdById: issues.createdById,
    })
    .from(issues)
    .where(eq(issues.id, p.issueId))
    .limit(1);
  if (!row) return;
  if (p.stays) {
    const actor = await actorOf(p, row.createdById);
    await postIssueNotice({
      issueId: p.issueId,
      authorId: actor.type === 'user' ? actor.id : actor.ownerId,
      body: staysNote(failedWhat(p), row.status, p.stays),
    });
    return;
  }
  if (!PAST_BUILD.has(row.status)) return;
  // a short at `awaiting_release` is the release's to hold, naming it (`release-batch` criteria hold,
  // RELEASE_CRITERIA_UNEARNED); only `closed`, which says the criteria were met, is contradicted (ISS-1989)
  if (p.verdict === 'short' && row.status !== 'closed') return;
  const actor = await actorOf(p, row.createdById);
  await sendBack(
    row,
    actor,
    failedWhat(p),
    p.verdict === 'short'
      ? 'A short verdict reopens the issue that owns the work, as a fail does'
      : 'A failing verdict reopens the issue that owns the work',
  );
}

type ReopenRow = Pick<typeof issues.$inferSelect, 'id' | 'projectId' | 'status' | 'reopenCount'>;

/** Move a resolved issue to `reopen` for `what`; the machine's refusal is thrown, for the caller to say. */
export async function moveToReopen(
  row: ReopenRow,
  actor: TransitionActor,
  what: string,
  rule: string,
): Promise<void> {
  await transitionIssueStatus(row, 'reopen', actor, {
    transitionReason: `${what}. ${rule}: correct it here, not in a new issue.`,
    // the reopen is a defect stall on the issue, ended by its next merge mark (REQ-67 BC-6)
    beforeStatusWrite: (tx) =>
      startStall(tx, { projectId: row.projectId, cause: 'defect', issueId: row.id }),
  });
}

/** Move a resolved issue to `reopen` for `what`, or say on it by name why the machine refused. */
async function sendBack(
  row: ReopenRow,
  actor: TransitionActor,
  what: string,
  rule: string,
): Promise<'reopened' | 'refused'> {
  try {
    await moveToReopen(row, actor, what, rule);
    return 'reopened';
  } catch (err) {
    if (!(err instanceof RefusalError)) throw err;
    const [refusal] = err.refusals;
    logger.warn({ issueId: row.id, code: refusal?.code }, 'a failing check could not reopen');
    await postIssueNotice({
      issueId: row.id,
      authorId: actor.type === 'user' ? actor.id : actor.ownerId,
      body: `${what}, and it stays at \`${row.status}\`: the move to \`reopen\` was refused (${refusal?.code ?? err.fallbackCode}: ${refusal?.detail ?? err.message}).`,
    });
    return 'refused';
  }
}

/**
 * A check core runs on a release (the replay of the room agent's replies, ISS-1528) failed on work
 * this issue carries: it goes back to `reopen` where it is past its build, as a failing verdict sends
 * it (`reopenOnFail`), and where it is not, the failure is said on it. Core authors the move: no
 * verdict row stands for it (a verdict names an account or a box, and core is neither), so the actor
 * is the one a fail naming no author falls back to, the issue's own author, and the reason names
 * the check. Answers whether the issue moved.
 */
export async function reopenOnCheckFail(p: {
  issueId: string;
  what: string;
}): Promise<'reopened' | 'stays' | 'unknown'> {
  const [row] = await db
    .select({
      id: issues.id,
      projectId: issues.projectId,
      status: issues.status,
      reopenCount: issues.reopenCount,
      createdById: issues.createdById,
    })
    .from(issues)
    .where(eq(issues.id, p.issueId))
    .limit(1);
  if (!row) return 'unknown';
  const actor: TransitionActor = { type: 'user', id: row.createdById, agency: 'agent' };
  if (!PAST_BUILD.has(row.status)) {
    await postIssueNotice({
      issueId: row.id,
      authorId: row.createdById,
      body: `${p.what}. It stays at \`${row.status}\`, which is still being built: fix it here.`,
    });
    return 'stays';
  }
  const moved = await sendBack(
    row,
    actor,
    p.what,
    'A failing release check reopens the issue that owns the work',
  );
  return moved === 'reopened' ? 'reopened' : 'stays';
}

export function registerFailReopen(): void {
  consume('verdict.recorded', {
    name: 'issue-fail-reopen',
    handle: async (p) => {
      if (p.failed) await reopenOnFail({ ...p.failed, issueId: p.issueId, verdictId: p.verdictId });
    },
  });
}
