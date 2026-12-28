// Which seat an agent's token arrived from (ISS-2095): writing a project never says "master".

import { JOB_ACT_HEADER } from '@forge/contracts/jobs';
import {
  PANE_SEATS_CAPABILITY,
  RUN_CONTEXT_RUN_HEADER,
  RUN_CONTEXT_SEAT_HEADER,
} from '@forge/contracts/run-context';
import {
  isTurnTokenName,
  TOKEN_HOLDER_PREFIXES,
  WORKSPACE_TOKEN_NAME_PREFIX,
} from '../credentials/pat-format.js';
import type { CallerSeat } from '../credentials/pat-scope.js';
import type { PatPrincipal } from '../middleware/require-pat.js';
import { permissionsPort } from './ports.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHECKOUT = new RegExp(`^${WORKSPACE_TOKEN_NAME_PREFIX}([^:]+):([^ ]+)`);

export type SeatCaller = Pick<
  PatPrincipal,
  'agency' | 'agentUserId' | 'name' | 'projectIds' | 'boundProjectId' | 'deviceId'
>;

export async function callerSeatOf(
  caller: SeatCaller,
  said: { job: string | undefined; run: string | undefined; seat?: string | undefined },
): Promise<CallerSeat | undefined> {
  if (caller.agency !== 'agent') return undefined;
  const fenced = caller.boundProjectId ?? caller.projectIds?.[0] ?? null;
  const other = (what: string): CallerSeat => ({ kind: 'other', projectId: fenced, what });
  const holder = TOKEN_HOLDER_PREFIXES.find(([prefix]) => caller.name.startsWith(prefix))?.[1];
  if (holder === 'steward') return { kind: 'steward', projectId: fenced, what: 'the steward' };
  const checkout = CHECKOUT.exec(caller.name);
  if (!checkout) {
    if (isTurnTokenName(caller.name) && caller.agentUserId === null)
      return { kind: 'person', projectId: fenced, what: 'a chat session acting as a person' };
    if (isTurnTokenName(caller.name)) return other("a chat session's turn token");
    if (holder === 'box') return other("a box's own device credential");
    return other("an agent account's own token, which no box placed as a master");
  }
  const [, deviceId = '', projectId = ''] = checkout;
  if (deviceId !== caller.deviceId) return other('a checkout token on another box than its own');
  const job = said.job?.trim();
  if (job) return jobSeat(job, projectId);
  const run = said.run?.trim();
  if (run)
    return other(`a run's call (it names run ${run.slice(0, 64)} in ${RUN_CONTEXT_RUN_HEADER})`);
  const pane = await permissionsPort('masterPaneOf')({ deviceId, projectId });
  if (!pane)
    return other('the checkout token of a box holding no live master session of this project');
  const master: CallerSeat = { kind: 'master', projectId, what: "the project's placed master" };
  const seat = said.seat?.trim();
  if (seat === 'lead') return master;
  if (seat)
    return other(
      `a call from inside the master's pane that is not its own (it names seat ${seat.slice(0, 32)} in ${RUN_CONTEXT_SEAT_HEADER}, and only \`lead\` is the master's)`,
    );
  // Priced amnesty: a box whose runner predates pane seats cannot tell its master from a run that
  // calls from outside its own checkout, and reads as the master. Ends once it declares paneSeats.
  if (pane.openRuns.length === 0 || !pane.speaksSeats) return master;
  return other(
    `a call on the master's checkout credential naming no seat in ${RUN_CONTEXT_SEAT_HEADER} while ${pane.openRuns.length} run(s) are open under the master (${pane.openRuns.slice(0, 3).join(', ')}), so it may be one of theirs; this box declared ${PANE_SEATS_CAPABILITY}, and the master's own calls through \`forge-runner api\` in its pane name seat lead`,
  );
}

async function jobSeat(jobId: string, projectId: string): Promise<CallerSeat> {
  const job = UUID.test(jobId) ? await permissionsPort('jobOf')(jobId) : null;
  const release =
    job?.type === 'release_batch' && job.projectId === projectId && job.status !== 'cancelled';
  return {
    kind: release ? 'release-job' : 'other',
    projectId,
    what: `a ${job ? job.type : 'unknown'} job's call (it names job ${jobId.slice(0, 64)} in ${JOB_ACT_HEADER})`,
  };
}
