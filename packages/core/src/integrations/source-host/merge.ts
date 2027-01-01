import type { MergeRefusalCode } from '@forge/contracts/issues';
import type { MergedHead } from '@forge/contracts/landing-artifacts';
import { eq } from 'drizzle-orm';
import { db, type Tx } from '../../db/client.js';
import { type ChangeRequestReading, repoPullRequests } from '../../db/schema-repo-projection.js';
import { refuser } from '../../lib/refusal.js';
import { forgeReads, recordDelivery, updateDelivery } from '../index.js';
import { SourceHostUnavailable } from './errors.js';
import { type ReleasePin, readBeforeMerge } from './merge-landed.js';
import { outcomeUnconfirmed, readBackMerge } from './merge-unknown.js';
import { readMergedHead } from './merged-head.js';
import { markPullRequestMerged } from './projection.js';
import { projectChecksAfterMerge } from './read-projection.js';
import { linksOfPullRequest, type NamedLink } from './repo-projection.js';
import { sourceHostForBinding } from './resolve.js';
import type { HostMergeResult, SourceHost } from './types.js';

/** The delivery event every merge, refusal and already-merged reading is logged under. */
const MERGE_EVENT = 'pull_request.merge';

/** Every merge method any host has. A host that lacks one refuses it by name (`words.mergeMethods`). */
export const CHANGE_REQUEST_MERGE_METHODS = ['merge', 'squash', 'rebase'] as const;
type ChangeRequestMergeMethod = (typeof CHANGE_REQUEST_MERGE_METHODS)[number];

/**
 * Writes the issue's merge stamp in the transaction that marks the projection row, and answers whether
 * it wrote — or why the commit was refused as this issue's landing, which the caller records on the
 * issue. Supplied by the caller, which owns the stamp; the adapter owns only the row.
 */
export type IssueMergeStamp = (
  tx: Tx,
  args: {
    /** The stored request whose merge this is, whose links named the issue. */
    pullRequestId: string;
    /**
     * Whether Forge's own call merged it now. False where the host answered it already merged —
     * possibly through another request's commits — so whose landing it is is the commit's to say.
     */
    performed: boolean;
    issueId: string;
    /** The reading of the request that named the issue: its branch's lead or tail, title or body. */
    namedBy: ChangeRequestReading;
    commitSha: string;
    mergedAt: Date;
    target: string;
    /** The request's head and whether its tree is the landing's, read from the host at the merge. */
    head: MergedHead | null;
  },
) => Promise<{
  wrote: boolean;
  refused?: { code: string; detail: string } | null;
  /** The issue was not written to at all, and why: one already over is no landing's (ISS-1027). */
  skipped?: { status: string; detail: string } | null;
}>;

/** An issue the merged request links whose stamp was refused, and why. */
interface RefusedStamp {
  issueId: string;
  code: string;
  detail: string;
  namedBy: ChangeRequestReading;
}

/** An issue the merged request links that the stamp left untouched, its status and what named it. */
interface SkippedStamp {
  issueId: string;
  status: string;
  namedBy: ChangeRequestReading;
  detail: string;
}

/**
 * Every issue the merged request links, the reading that named it, and what its stamp did: wrote it,
 * skipped it, refused it, or found this landing already held.
 */
interface LinkedStamp {
  issueId: string;
  namedBy: ChangeRequestReading;
  stamp: 'stamped' | 'skipped' | 'refused' | 'held';
}

interface Evidence {
  stamped: boolean;
  stampedIssues: string[];
  refusedStamps: RefusedStamp[];
  skippedStamps: SkippedStamp[];
  linkedIssues: LinkedStamp[];
}

interface MergeRequest {
  /** The `repo_pull_requests` row to merge. */
  pullRequestId: string;
  /** Who asked. A merge with nobody's name on it is refused before anything is read. */
  requestedBy: string;
  /** The pipeline run this merge belongs to, where there is one. */
  runId?: string | null;
  /** The head the caller believed it was merging. A head that moved is refused, never re-aimed. */
  expectedHeadSha?: string | undefined;
  /**
   * The head a release step merges at, derived by core from the release's approval or cut, never
   * from the caller (`release-batch/change-request-merge.ts:admitChangeRequestMerge`). A request
   * carrying another head is refused `release-head-moved`, naming both and the commits between.
   */
  releasePin?: ReleasePin | undefined;
  method?: ChangeRequestMergeMethod | undefined;
}

/** The checks on the merged request's head, read once it landed, or why they were not. */
type MergeChecks = Awaited<ReturnType<typeof projectChecksAfterMerge>>;

type MergeOutcome =
  | {
      kind: 'merged';
      deliveryId: string;
      commitSha: string;
      mergedAt: Date;
      /** The branch the host merged into, which every stamped issue records as its target. */
      target: string;
      /** False where the row already carried this evidence — a second reading of one merge. */
      stamped: boolean;
      /** Every issue this merge stamped: each one the request delivers (REQ-63 BC-4). */
      stampedIssues: string[];
      /** Every linked issue the commit is not the landing of, refused rather than stamped. */
      refusedStamps: RefusedStamp[];
      /** Every linked issue already over, closed or dropped, left untouched (ISS-1027). */
      skippedStamps: SkippedStamp[];
      /** Every linked issue, what named it and what its stamp did. */
      linkedIssues: LinkedStamp[];
      checks: MergeChecks;
      /** Where the merge call went unconfirmed and the request was read back merged: what it hit. */
      observedAfter: string | null;
    }
  | {
      kind: 'already-merged';
      deliveryId: string;
      commitSha: string;
      mergedAt: Date;
      target: string;
      stamped: boolean;
      stampedIssues: string[];
      refusedStamps: RefusedStamp[];
      skippedStamps: SkippedStamp[];
      linkedIssues: LinkedStamp[];
      checks: MergeChecks;
      observedAfter: string | null;
    }
  | { kind: 'refused'; deliveryId: string; reason: string; detail: string };

/** The caller-input faults a merge refuses before anything is read, answered by name at both doors. */
const refuseMerge = refuser<MergeRefusalCode>('MERGE_MARK_REFUSED');

interface StoredRow {
  id: string;
  projectId: string;
  bindingId: string;
  /** Every issue the request delivers (REQ-63 BC-4) and what named it; its merge stamps each. */
  links: NamedLink[];
  number: number;
  state: string;
  headSha: string;
}

async function storedRow(pullRequestId: string): Promise<StoredRow | null> {
  const [row] = await db
    .select({
      id: repoPullRequests.id,
      projectId: repoPullRequests.projectId,
      bindingId: repoPullRequests.bindingId,
      number: repoPullRequests.number,
      state: repoPullRequests.state,
      headSha: repoPullRequests.headSha,
      headRef: repoPullRequests.headRef,
    })
    .from(repoPullRequests)
    .where(eq(repoPullRequests.id, pullRequestId))
    .limit(1);
  if (!row) return null;
  return { ...row, links: await linksOfPullRequest(row.id, row.headRef) };
}

/**
 * The caller, checked before anything is read and long before anything is sent: a nameless merge is
 * refused, and so is a run belonging to another project — otherwise a caller authorised on one
 * project could hand any run id over and have it recorded as the authority for a merge on another.
 */
async function assertCaller(req: MergeRequest, projectId: string): Promise<void> {
  if (!req.requestedBy.trim()) {
    throw refuseMerge(
      'MERGE_REQUESTER_MISSING',
      'merge: a merge needs `requestedBy` — the identity this merge is made for. Forge merges as ' +
        'its own credential and records who asked; a merge with nobody on it is refused rather ' +
        'than attributed to the credential alone.',
    );
  }
  if (!req.runId) return;
  const runProjectId = await forgeReads().runProjectOf(req.runId);
  if (runProjectId === null) {
    throw refuseMerge(
      'MERGE_RUN_NOT_FOUND',
      `merge: \`runId\` ${req.runId} names no pipeline run, so there is no run this merge is made for`,
      '/runId',
    );
  }
  if (runProjectId !== projectId) {
    throw refuseMerge(
      'MERGE_RUN_OF_ANOTHER_PROJECT',
      `merge: \`runId\` ${req.runId} belongs to another project than the change request it was sent with — a merge is authorised by a run on its own project, and Forge will not record one project's run as the authority for another's merge`,
      '/runId',
    );
  }
}

/** The evidence write: the issue's stamp and the projection row, together or not at all. */
async function writeEvidence(args: {
  row: StoredRow;
  performed: boolean;
  host: SourceHost;
  commitSha: string;
  mergedAt: Date;
  target: string;
  head: MergedHead | null;
  stampIssue: IssueMergeStamp;
}): Promise<Evidence> {
  const { row, host, commitSha, mergedAt, target, head, stampIssue, performed } = args;
  try {
    return await db.transaction(async (tx) => {
      const out: Evidence = {
        stamped: false,
        stampedIssues: [],
        refusedStamps: [],
        skippedStamps: [],
        linkedIssues: [],
      };
      for (const { issueId, namedBy } of row.links) {
        const stamp = await stampIssue(tx, {
          pullRequestId: row.id,
          performed,
          issueId,
          namedBy,
          commitSha,
          mergedAt,
          target,
          head,
        });
        if (stamp.wrote) out.stampedIssues.push(issueId);
        if (stamp.refused) out.refusedStamps.push({ issueId, namedBy, ...stamp.refused });
        if (stamp.skipped) out.skippedStamps.push({ issueId, namedBy, ...stamp.skipped });
        out.linkedIssues.push({
          issueId,
          namedBy,
          stamp: stamp.wrote
            ? 'stamped'
            : stamp.skipped
              ? 'skipped'
              : stamp.refused
                ? 'refused'
                : 'held',
        });
      }
      await markPullRequestMerged(tx, row.id, { commitSha, mergedAt });
      return { ...out, stamped: out.stampedIssues.length > 0 };
    });
  } catch (err) {
    throw new Error(
      `${host.provider}: ${host.words.changeRequest} ${host.words.sigil}${row.number} MERGED at ${commitSha}, and recording it failed — ` +
        `the commit is on the base branch and Forge's record of it is not. ` +
        `The host's merged delivery, or another call to this verb, writes the same ` +
        `evidence without merging again. Underlying failure: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}

async function refuse(deliveryId: string, reason: string, detail: string): Promise<MergeOutcome> {
  await updateDelivery(deliveryId, {
    status: 'refused',
    errorMessage: detail,
    response: { reason },
    completedAt: new Date(),
  });
  return { kind: 'refused', deliveryId, reason, detail };
}

/**
 * The host's merge, or, where its outcome is unknown, what the request reads as now
 * (`merge-unknown.ts`): never a throw a caller would answer by merging again.
 */
async function mergeOrReadBack(
  host: SourceHost,
  args: Parameters<SourceHost['merge']>[0],
): Promise<HostMergeResult | Awaited<ReturnType<typeof readBackMerge>>> {
  let result: HostMergeResult;
  try {
    result = await host.merge(args);
  } catch (err) {
    const failure = err instanceof Error ? err.message : String(err);
    return readBackMerge(host, args.number, failure, null);
  }
  if (result.kind === 'refused' && outcomeUnconfirmed(result)) {
    return readBackMerge(host, args.number, result.reason, result);
  }
  return result;
}

/**
 * Merge one stored change request through the host its binding serves, and record the landing.
 * Before anything is sent the host is read (`merge-landed.ts:readBeforeMerge`): a head the target
 * already holds answers already merged with the landing found there, and a release request whose
 * head is not its pin is refused by name. After an unconfirmed merge the target is read again
 * (`merge-unknown.ts:readBackMerge`), so a retry never merges twice.
 *
 * `expectBindingId` is how a caller authorised for ONE binding says so: a dispatch holding a context
 * for binding A and a row belonging to binding B would validate A and then MERGE on B's repository.
 */
export async function mergeStoredChangeRequest(
  req: MergeRequest,
  stampIssue: IssueMergeStamp,
  expectBindingId?: string,
): Promise<MergeOutcome | null> {
  const row = await storedRow(req.pullRequestId);
  if (!row) return null;
  if (expectBindingId !== undefined && row.bindingId !== expectBindingId) {
    throw new SourceHostUnavailable(
      'no_binding',
      `change request ${req.pullRequestId} is stored under binding ${row.bindingId}, and this merge was authorised for ${expectBindingId} — Forge will not merge on a repository the caller did not name`,
      row.bindingId,
    );
  }
  await assertCaller(req, row.projectId);

  const deliveryId = await recordDelivery({
    bindingId: row.bindingId,
    direction: 'outbound',
    eventName: MERGE_EVENT,
    payload: {
      pullRequestId: row.id,
      number: row.number,
      issueIds: row.links.map((l) => l.issueId),
      requestedBy: req.requestedBy,
      runId: req.runId ?? null,
      expectedHeadSha: req.expectedHeadSha ?? null,
      releasePin: req.releasePin ?? null,
      method: req.method ?? 'merge',
    },
    status: 'pending',
  });

  // A refusal settles the delivery `refused` with its reason. A throw past this point — the host
  // unreachable, a 5xx, evidence that failed to write — settles it `failed` with its message; a merge
  // delivery is never left pending.
  try {
    let host: SourceHost;
    try {
      host = await sourceHostForBinding(row.bindingId, row.projectId);
    } catch (err) {
      if (err instanceof SourceHostUnavailable) return refuse(deliveryId, err.reason, err.message);
      throw err;
    }

    const method = req.method ?? 'merge';
    if (!host.words.mergeMethods.includes(method)) {
      return refuse(
        deliveryId,
        'method-unsupported',
        `${host.provider} has no \`${method}\` merge — it has ${host.words.mergeMethods.map((m) => `\`${m}\``).join(', ')}. It is refused rather than defaulted, because a different method lands a different shape of history on the base branch.`,
      );
    }

    // the target is read before anything is sent: a head it already holds is the landing, and a
    // release request carrying another head than its pin is refused, so nothing merges twice or blind
    const before = await readBeforeMerge(host, row.number, req.releasePin ?? null);
    if (before.kind === 'refused') return refuse(deliveryId, before.reason, before.detail);
    const result =
      before.kind === 'already-merged'
        ? before
        : await mergeOrReadBack(host, {
            number: row.number,
            expectedHeadSha: req.releasePin?.sha ?? req.expectedHeadSha,
            method,
          });
    if (result.kind === 'refused') return refuse(deliveryId, result.reason, result.detail);
    const observedAfter =
      'observedAfter' in result && typeof result.observedAfter === 'string'
        ? result.observedAfter
        : null;

    const head = await readMergedHead((a, b) => host.sameTree(a, b), result.head, result.commitSha);
    const evidence = await writeEvidence({
      row,
      // a landing read back after an unconfirmed call may be anyone's: the commit says whose
      performed: result.kind === 'merged' && observedAfter === null,
      host,
      commitSha: result.commitSha,
      mergedAt: result.mergedAt,
      target: result.target,
      head,
      stampIssue,
    });
    // a binding no webhook reaches learns its checks only by asking; the landing is recorded by
    // here, so a read that fails is reported on the outcome and never undoes it
    const checks = await projectChecksAfterMerge(host, {
      id: row.id,
      number: row.number,
      headSha: result.head ?? row.headSha,
    });
    await updateDelivery(deliveryId, {
      status: 'ok',
      response:
        result.kind === 'already-merged'
          ? {
              alreadyMerged: true,
              ...(before.kind === 'already-merged' ? { foundOnTarget: result.target } : {}),
              commitSha: result.commitSha,
              target: result.target,
              ...evidence,
            }
          : {
              commitSha: result.commitSha,
              target: result.target,
              requestedBy: req.requestedBy,
              ...(observedAfter ? { observedAfter } : {}),
              ...evidence,
            },
      completedAt: new Date(),
    });
    return {
      kind: result.kind,
      deliveryId,
      commitSha: result.commitSha,
      mergedAt: result.mergedAt,
      target: result.target,
      ...evidence,
      checks,
      observedAfter,
    };
  } catch (err) {
    await updateDelivery(deliveryId, {
      status: 'failed',
      errorMessage: err instanceof Error ? err.message : String(err),
      completedAt: new Date(),
    });
    throw err;
  }
}
