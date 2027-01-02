import {
  type ScheduleRefusalCode,
  type ScheduleRunRecord,
  scheduleRunRecordSchema,
} from '@forge/contracts/schedules';
import { loadProjectAccess } from '../lib/authz.js';
import { refuser } from '../lib/refusal.js';
import { notFound } from '../middleware/route-errors.js';
import { requireDeclared } from '../permissions/index.js';
import { fireSessionProjectOf, recordRunRecord } from './fires.js';

export { scheduleRunRecordSchema };

const refuse = refuser<ScheduleRefusalCode>('SCHEDULE_REFUSED');

export function runRecordBrief(run: {
  fireId: string;
  schedule: { id: string; projectId: string };
  ranOn: string;
}): string {
  const { fireId, schedule } = run;
  const last =
    run.ranOn === schedule.projectId
      ? ` Its record is \`record\` on the fire before yours: forge-runner api 'projects/${schedule.projectId}/automation/schedules/${schedule.id}?firesLimit=2'.`
      : '';
  return `---
This is a scheduled run, fire ${fireId}. End it by posting its run record once, after any other report this run owes and before your turn ends:

forge-runner api schedules/runs/${fireId}/record -X POST -d '{ "delta": "...", "conclusion": "...", "action": { "taken": true, "said": "...", "evidence": "..." }, "next": { "what": "...", "who": "...", "when": "..." } }'

- delta: what changed since this schedule's last run.${last}
- conclusion: what you make of it.
- action: what you did, with its evidence (an id, a sha, a message) in \`evidence\`. Where you did nothing, \`taken: false\` and \`said\` gives why and what would make action due.
- next: what happens next, who does it and when.
- readFirst (optional): where you weighed proposing an issue, the earlier fires (\`fires\`, ids) and the closed or shipped issues (\`issues\`, keys) you read first.
- failure (optional): where a deploy or a repository read was refused, \`{ "kind": "deploy" | "repository_read" }\` with \`verification\` (the integration check you ran and what it said) and \`case\` (the case you opened to the seat that holds the access), each once you have it. One with neither is listed on the project's Automation page as unplaced.
Reading and reporting status is not an action. A run that could not do its job at all (a read refused, a door closed) is not a run that found nothing to do: post \`"couldNotAct": true\` beside the four, with \`said\` giving what stopped it. It then ends as failed, and counts toward no stretch of the interval. A run that ends with no record, failed or not, is flagged to this schedule's owner, and three runs in a row that took no action stretch the schedule's interval or end it.`;
}

export async function postRunRecord(args: {
  fireId: string;
  record: ScheduleRunRecord;
  userId: string;
}): Promise<{ fireId: string; recorded: true }> {
  const projectId = await fireSessionProjectOf(args.fireId);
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
