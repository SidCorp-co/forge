// The four-line record a scheduled agent run ends in (ISS-2047, REQ-139): the brief that teaches the
// run to post it, and the door that keeps it on the run's fire. Core takes no step on the run's behalf:
// a run that posts none is flagged to the schedule's owner by `agent-runs.ts`, its fire still the
// session's own end.

import {
  type ScheduleRefusalCode,
  type ScheduleRunRecord,
  scheduleRunRecordSchema,
} from '@forge/contracts/schedules';
import { loadProjectAccess } from '../lib/authz.js';
import { refuser } from '../lib/refusal.js';
import { notFound } from '../middleware/route-errors.js';
import { requireDeclared } from '../permissions/index.js';
import { fireProjectOf, recordRunRecord } from './fires.js';

export { scheduleRunRecordSchema };

const refuse = refuser<ScheduleRefusalCode>('SCHEDULE_REFUSED');

/** What a prompt schedule's session is told, after its prompt, about how its run ends. */
export function runRecordBrief(fireId: string): string {
  return `---
This is a scheduled run, fire ${fireId}. End it by posting its run record once, before your turn ends:

forge-runner api schedules/runs/${fireId}/record -X POST -d '{ "delta": "...", "conclusion": "...", "action": { "taken": true, "said": "...", "evidence": "..." }, "next": { "what": "...", "who": "...", "when": "..." } }'

- delta: what changed since this schedule's last run. conclusion: what you make of it.
- action: what you did, with its evidence (an id, a sha, a message) in \`evidence\`. Where you did nothing, \`taken: false\` and \`said\` gives why and what would make action due.
- next: what happens next, who does it and when.
Reading and reporting status is not an action. A run that ends with no record is flagged to this schedule's owner, and three runs in a row that took no action stretch the schedule's interval or end it.`;
}

/** Keep a run's record on its fire, refusing by name what cannot stand. */
export async function postRunRecord(args: {
  fireId: string;
  record: ScheduleRunRecord;
  userId: string;
}): Promise<{ fireId: string; recorded: true }> {
  const projectId = await fireProjectOf(args.fireId);
  if (!projectId) throw notFound('schedule run not found');
  requireDeclared(await loadProjectAccess(projectId, args.userId));
  const { action } = args.record;
  if (action.taken && !action.evidence) {
    throw refuse(
      'SCHEDULE_RECORD_NO_EVIDENCE',
      'action.taken is true and action.evidence is missing: name the id, sha or message that shows what you did, or post taken: false with said giving why nothing was done and what would make action due',
    );
  }
  const kept = await recordRunRecord(args.fireId, args.record);
  if (!kept.ok) {
    if (kept.refusal === 'unknown-fire') throw notFound('schedule run not found');
    throw kept.refusal === 'not-an-agent-run'
      ? refuse(
          'SCHEDULE_RECORD_NOT_AN_AGENT_RUN',
          `fire ${args.fireId} started no agent session, so it owes no run record`,
        )
      : refuse(
          'SCHEDULE_RECORD_RUN_ENDED',
          `fire ${args.fireId} has ended and takes no record now; its end is already on its schedule's record`,
        );
  }
  return { fireId: args.fireId, recorded: true };
}
