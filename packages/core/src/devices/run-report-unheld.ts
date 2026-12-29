// ISS-2351 (FB-1742): gwork's judge run 84ef126b closed on a report naming two verdict ids the record
// never held. A close names, on its run, each verdict id its report cites that no verdict of the project
// holds, for the master reading `runs/standing`; the close itself is kept as sent, never refused.

import { RUN_REPORT_UNHELD_METADATA_KEY } from '@forge/contracts/agent-sessions';
import { verdictIdsNamed, verdictIdsNotHeld } from '../issues/index.js';
import { writeRunMetadata } from '../pipeline/index.js';

/** The verdict ids `report` names that the record lacks, written on the run where there are any. */
export async function flagReportUnheld(
  run: { runId: string | null; projectId: string | null },
  report: string | undefined,
): Promise<string[]> {
  if (!run.runId || !run.projectId || !report) return [];
  const unheld = await verdictIdsNotHeld(run.projectId, verdictIdsNamed(report));
  if (unheld.length > 0) {
    await writeRunMetadata(run.runId, {
      merge: { [RUN_REPORT_UNHELD_METADATA_KEY]: unheld },
      touch: false,
    });
  }
  return unheld;
}
