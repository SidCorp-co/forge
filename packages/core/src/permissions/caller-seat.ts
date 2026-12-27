// Which seat an agent's token arrived from (ISS-2095). One checkout credential serves a box's master
// and everything it starts, and any agent token may write a project, so writing it never says
// "master". The master is the checkout credential of a box holding a live master session of that
// project, on a call that names no run and no job: the runner names those on every call a run or a
// job pane makes (`x-forge-run`, `x-forge-job`).

import { JOB_ACT_HEADER } from '@forge/contracts/jobs';
import { RUN_CONTEXT_RUN_HEADER } from '@forge/contracts/run-context';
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
  'agency' | 'name' | 'projectIds' | 'boundProjectId' | 'deviceId'
>;

/** The seat of an agent's token; undefined for a person's, which no seat narrows. */
export async function callerSeatOf(
  caller: SeatCaller,
  header: (name: string) => string | undefined,
): Promise<CallerSeat | undefined> {
  if (caller.agency !== 'agent') return undefined;
  const fenced = caller.boundProjectId ?? caller.projectIds?.[0] ?? null;
  const other = (what: string): CallerSeat => ({ kind: 'other', projectId: fenced, what });
  const holder = TOKEN_HOLDER_PREFIXES.find(([prefix]) => caller.name.startsWith(prefix))?.[1];
  if (holder === 'steward') return { kind: 'steward', projectId: fenced, what: 'the steward' };
  const checkout = CHECKOUT.exec(caller.name);
  if (!checkout) {
    if (isTurnTokenName(caller.name)) return other("a chat session's turn token");
    if (holder === 'box') return other("a box's own device credential");
    return other("an agent account's own token, which no box placed as a master");
  }
  const [, deviceId = '', projectId = ''] = checkout;
  if (deviceId !== caller.deviceId) return other('a checkout token on another box than its own');
  const job = header(JOB_ACT_HEADER)?.trim();
  if (job) return jobSeat(job, projectId);
  const run = header(RUN_CONTEXT_RUN_HEADER)?.trim();
  if (run) return other(`a run's call (it names run ${run.slice(0, 64)} in ${RUN_CONTEXT_RUN_HEADER})`);
  return (await permissionsPort('liveMasterSessionOf')({ deviceId, projectId }))
    ? { kind: 'master', projectId, what: "the project's placed master" }
    : other("the checkout token of a box holding no live master session of this project");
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
