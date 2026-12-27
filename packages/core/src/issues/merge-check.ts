/**
 * The merge check's record half (Issue to release r20 `rule-merge`; REQ-36 BC-9, BC-15, BC-17;
 * ISS-472). A project's own check runs the code half — on this repository `scripts/merge-check.mjs`:
 * the typecheck, the direct tests of the touched files, their direct integration tests and the
 * conformance gate, on the change rebased onto the latest base, and the issue's kept probes run
 * against it — and sends its report here. Core refuses a report a merge may not rely on, holds its
 * probes to the ones the criteria its change claims keep now and its standing criteria to their live
 * latest verdicts (`probeRefusals`), asks the issue's approved new patterns for their catalog
 * pages in the change where gate `patterns` is enforced, and records a passing check on the issue: each of its checks once, with its
 * kind and duration, as a check run of the run that sent it (`check-runs.ts`, ISS-474), and the
 * verification record naming them and the catalog pages the change carried (`pattern-entry.ts`). The merge mark then asks for that record (`uncheckedMergeRefusal`).
 *
 * A batch's one report (ISS-1294) names each issue's probes and standing under its id: the issue it is
 * recorded on is held to its own (`merge-check-batch.ts:reportForIssue`), and one it does not name is
 * refused MERGE_CHECK_ISSUE_NOT_COVERED.
 *
 * A report on the fast lane (REQ-39 BC-7) runs fewer checks, so it stands only for the change a person
 * approved in its live preview: the fast lane's own rule, asked through `fastLaneMergeRefusal`, holds
 * its patch id to the approved one and its files to the lane.
 *
 * On a project delivering fast (REQ-79, every project's default) a report needs only build and the
 * scoped tests, and a red it names as cleanup debt rated below high passes; its rating and that debt
 * go to the cleanup ledger in the check's transaction (`recordMergeCheckCleanup`), and the record names
 * each red it passed by its check and that debt's id, and the lane the merge was held to.
 *
 * The report is the box's word, as a mark without an observed commit is: core cannot rerun the
 * checks, so the record says what the box ran and when, and is written by core only after core's own
 * rules held.
 */

import { fastDeliveryOf } from '@forge/contracts/delivery-policy';
import { gateSays, projectGate, type ResolvedGate } from '@forge/contracts/gate-profiles';
import type { MergeCheckRefusalCode, MergeCheckReport } from '@forge/contracts/merge-check';
import { db } from '../db/client.js';
import { gateRefusal } from '../lib/gated.js';
import { RefusalError, refuser } from '../lib/refusal.js';
import type { Actor } from './activity.js';
import { checkRunSessionOf, writeCheckRuns } from './check-runs.js';
import { cleanupOwesLandingCheck } from './cleanup-landing-port.js';
import { movedOf, movedSaid } from './criteria/moved.js';
import { readCriteriaWithDrafts } from './criteria/service.js';
import { issueDisplayIds } from './display-ids.js';
import { readIssueGates } from './gates.js';
import { reportForIssue } from './merge-check-batch.js';
import {
  type CheckOwedBy,
  missingCheckDetail,
  passingRanges,
  rangeCovers,
} from './merge-check-coverage.js';
import { checkRefusal, probeRefusals, recordFields } from './merge-check-rules.js';
import { catalogPageFields, hasApprovedNewPattern, patternEntryRefusal } from './pattern-entry.js';
import { fastLaneMergeRefusal, readProjectDocument, recordMergeCheckCleanup } from './ports.js';
import { listRecordEvents, type RecordEvent, writeCoreRecord } from './record-events/store.js';
import { advanceStepOnEvidence, tellStepMoved } from './work-state.js';

const refuse = refuser<MergeCheckRefusalCode>('MERGE_CHECK_REFUSED');

/**
 * Record a passing merge check on the issue — its checks as check runs and its verification record,
 * in one transaction — or refuse the report by the name of what failed, writing nothing.
 */
export async function recordMergeCheck(args: {
  issue: { id: string; projectId: string };
  report: MergeCheckReport;
  actor: Actor;
  /** The device a box credential belongs to; null for a person's. */
  box: string | null;
}): Promise<RecordEvent> {
  const { issue } = args;
  const held = await readProjectDocument(issue.projectId);
  const fastDelivery = fastDeliveryOf(held?.document.delivery);
  const fault = checkRefusal(args.report, fastDelivery);
  if (fault) throw refuse(fault.code, fault.detail, fault.path);
  // a batch's report holds each issue's probes and standing under its id (ISS-1294): this issue is
  // held to its own, and an issue the batch's report does not name is refused by name
  const ref = args.report.issues
    ? ((await issueDisplayIds([issue.id])).get(issue.id) ?? issue.id)
    : issue.id;
  const own = reportForIssue(args.report, { id: issue.id, ref });
  if (own.refusal) throw refuse(own.refusal.code, own.refusal.detail, own.refusal.path);
  const report = own.report;
  const criteria = await readCriteriaWithDrafts(issue);
  const moved = [...(await movedOf(db, issue.id)).values()];
  const probes = probeRefusals(report, criteria, new Map(moved.map((m) => [m.n, movedSaid(m)])));
  if (probes.length) throw new RefusalError(probes, 'MERGE_CHECK_REFUSED');
  if (report.lane === 'fast') {
    const lane = await fastLaneMergeRefusal({
      issueId: issue.id,
      projectId: issue.projectId,
      report,
    });
    if (lane) throw new RefusalError([lane], 'MERGE_CHECK_REFUSED');
  }
  // gate `patterns` refuses merging an uncatalogued new pattern; where the profile turns it off the
  // check asks no page, as the mark and the move to awaiting_release ask none
  const patterns = projectGate(held?.document, null, 'patterns');
  const entry =
    patterns.mode === 'enforce'
      ? await patternEntryRefusal({
          issueId: issue.id,
          projectId: issue.projectId,
          paths: { commit: report.head, changes: report.touched },
        })
      : null;
  if (entry) {
    const said = gateRefusal(patterns, entry);
    throw refuse(said.code, said.detail, said.path);
  }
  const session = await checkRunSessionOf({ issue, box: args.box });
  if (!session.ok) throw new RefusalError(session.refusals, 'MERGE_CHECK_REFUSED');
  return db.transaction(async (tx) => {
    // a passing check is a change built: the step a builder that wrote none left moves on (ISS-951),
    // carried on the check runs' `issue.updated`, or told alone where the check wrote none (ISS-1181)
    const stepMoved =
      (await advanceStepOnEvidence(tx, issue.id, 'merge_checked', 'issue.updated')) !== null;
    const written = await writeCheckRuns(tx, {
      issueId: issue.id,
      projectId: issue.projectId,
      head: report.head,
      checks: report.checks,
      via: 'merge-check',
      runSessionId: session.session,
      actor: args.actor,
      stepMoved,
    });
    if (!written.ok) throw new RefusalError(written.refusals, 'MERGE_CHECK_REFUSED');
    if (stepMoved && written.recorded === 0) await tellStepMoved(tx, issue.projectId);
    // the rating and the reds passed as cleanup debt are the cleanup ledger's (REQ-79 BC-3, BC-4);
    // the record names each red it passed by the debt id the ledger gave it
    const debtIds = await recordMergeCheckCleanup(tx, {
      issueId: issue.id,
      projectId: issue.projectId,
      report,
      actor: args.actor,
    });
    const recorded = await writeCoreRecord(tx, {
      issueId: issue.id,
      actor: args.actor,
      kind: 'verification',
      // the catalog pages the change carried, whatever is approved now: a pattern approved after
      // this check, or a mark made before it, is asked against them at awaiting_release
      fields: [
        ...recordFields(report, criteria, { fastDelivery, debtIds }),
        ...catalogPageFields(report.touched),
      ],
    });
    return recorded;
  });
}

/**
 * What makes this mark owe a merge check, and the gate that asks it, or null where nothing does: gate
 * `merge_check` where the project's profile enforces it, else gate `patterns` for an issue adding an
 * approved new pattern (REQ-76).
 */
async function checkOwedBy(
  issueId: string,
  projectId: string,
): Promise<{ by: CheckOwedBy; gate: ResolvedGate | null } | null> {
  const gates = await readIssueGates(projectId);
  if (gates.merge_check.mode === 'enforce') return { by: 'project', gate: gates.merge_check };
  if (gates.patterns.mode === 'enforce' && (await hasApprovedNewPattern(issueId))) {
    return { by: 'pattern', gate: gates.patterns };
  }
  // no gate asks it: a change rated high on a project that deploys on land owes the check the
  // cleanup rule is asked at, whatever the gate profile says (REQ-79 r4 BC-5)
  return (await cleanupOwesLandingCheck({ issueId, projectId }))
    ? { by: 'cleanup', gate: null }
    : null;
}

/**
 * The merge mark's refusal where a merge check is owed and no passing one covers the commit marked
 * (its head, or a commit of its range base..head: REQ-79 BC-5), or null. A check is owed where the project declares `validation.mergeCheck: required`, or where the
 * issue introduces an approved new pattern, whose catalog page the check asks for. A merge the
 * source host's webhook records is not asked: it has already happened, and its CI gated it.
 */
export async function uncheckedMergeRefusal(args: {
  issueId: string;
  projectId: string;
  commit: string | null;
}): Promise<string | null> {
  const owed = await checkOwedBy(args.issueId, args.projectId);
  if (!owed) return null;
  const owedBy = owed.by;
  const records = await listRecordEvents(args.issueId, {
    kinds: ['verification'],
    kernelOnly: true,
  });
  const ranges = passingRanges(records);
  if (args.commit && rangeCovers(ranges, args.commit)) return null;
  const issueRef = (await issueDisplayIds([args.issueId])).get(args.issueId) ?? args.issueId;
  const said = missingCheckDetail({ issueRef, owedBy, commit: args.commit, ranges });
  return owed.gate ? `${said} ${gateSays(owed.gate)}` : said;
}

/**
 * The passing merge check whose range holds `commit`, as its base and head, or null where none does:
 * what a landing changed is read from the base, so an issue's earlier commits in the batch count
 * (ISS-1419), and the head is the batch's landed tip, whose file a contract version holds for each
 * commit the check covers (ISS-1437).
 */
export async function checkedLandingOf(
  issueId: string,
  commit: string,
): Promise<{ base: string | null; head: string } | null> {
  const records = await listRecordEvents(issueId, { kinds: ['verification'], kernelOnly: true });
  const range = passingRanges(records).find((r) => rangeCovers([r], commit));
  return range ? { base: range.base || null, head: range.head } : null;
}
