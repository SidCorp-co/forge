import type { TestingSecretsRefusalCode } from '@forge/contracts/project-config';
import { SELF_JOB } from '@forge/contracts/project-config';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { jobs } from '../db/schema.js';
import type { PatPrincipal } from '../middleware/require-pat.js';
import { judgedEnvironment, profileNotNamedSaid } from './judged-environment.js';
import { resolveForMaster } from './master-testing-secrets.js';
import { projectConfigPorts } from './ports.js';
import { resolveForRequirementRun } from './requirement-run-secrets.js';
import { resolveForReviewRun } from './review-run-secrets.js';
import { readProjectConfig } from './service.js';
import { insertEvents } from './variables-store.js';
import {
  type DeclaredRun,
  decryptedValues,
  judgedDeployment,
  profileRefs,
  type Refused,
  refuse,
  type SecretChoice,
  type TestingSecretsOutcome,
} from './testing-secret-values.js';

const JOB_CREDENTIAL_SHAPE =
  'The credential that reaches this route is the one a running job holds: issued to the box the job runs on and bound to the job’s project, so it names exactly one live job; or a box’s own credential with the id of a run a master on that box declared (its run id, or core’s session or run id for it) in place of the job id.';

const AMBIGUOUS_WAYS =
  'A job credential names the box and the project, and this box runs more than one session of the project, so the credential alone proves no one of them. A master or judge proves itself with a run core issued it: `forge-runner run declare --project <project id> --worktree <path>` (with `--issue <ISS-n>` for a run over an issue), then send the same call with the run id it prints in place of `self`. Nothing was read.';

/** The one live job this credential names, which must be the job asked about. */
export async function credentialJob(
  principal: PatPrincipal,
  asked: string,
): Promise<Refused | { ok: true; jobId: string }> {
  const context = await projectConfigPorts().jobOfCredential(principal);
  if (!context.ok) {
    if (context.reason === 'ambiguous_pipeline_context') {
      return refuse(422, 'TESTING_SECRETS_JOB_AMBIGUOUS', `${context.detail} ${AMBIGUOUS_WAYS}`);
    }
    return refuse(
      403,
      'TESTING_SECRETS_NOT_A_JOB_CREDENTIAL',
      `${context.detail} ${JOB_CREDENTIAL_SHAPE}`,
    );
  }
  if (context.context.jobId === null) {
    return refuse(
      403,
      'TESTING_SECRETS_NOT_A_JOB_CREDENTIAL',
      `This credential's session (${context.context.agentSessionId}) is running no job, so it judges no environment. ${JOB_CREDENTIAL_SHAPE}`,
    );
  }
  const jobId = asked === SELF_JOB ? context.context.jobId : asked;
  if (context.context.jobId !== jobId) {
    return refuse(
      403,
      'TESTING_SECRETS_FOREIGN_JOB',
      `This credential belongs to job ${context.context.jobId}, not job ${jobId}; a job reads only its own testing secrets.`,
      { credentialJobId: context.context.jobId },
    );
  }

  return { ok: true, jobId };
}

/** The job's row: any job of the project may read what its issue's environment grants (ISS-1635). */
async function judgingJob(jobId: string) {
  const [job] = await db
    .select({ projectId: jobs.projectId, issueId: jobs.issueId })
    .from(jobs)
    .where(eq(jobs.id, jobId))
    .limit(1);
  if (!job) {
    return refuse(403, 'TESTING_SECRETS_FOREIGN_JOB', `job ${jobId} does not exist.`);
  }
  return { ok: true as const, job };
}

// testing-secrets/resolve — a job credential reads the value behind the one actor, service or ref it
// names of the one testing profile its environment names, and nothing else (ISS-868). A run a master declared reads
// them the same way under its box's credential, naming itself (`resolveForDeclaredRun`).
interface TestingRead {
  principal: PatPrincipal;
  jobId: string;
  profileId: string;
  asked: SecretChoice | null;
  /** The environment the caller names to read (ISS-1407): taken for an issue with nothing landed. */
  environment?: string | null;
  /** The project a master reads for, where its credential names none (ISS-1659). */
  project?: string | null;
}

/**
 * The read, and the audit row a person's reveal writes, one `delivered` per value handed out,
 * whichever reader took it (ISS-2321): `GET /api/projects/:id/variables/events` names every read.
 */
export async function resolveTestingSecrets(args: TestingRead): Promise<TestingSecretsOutcome> {
  const outcome = await resolveRead(args);
  if (!outcome.ok) return outcome;
  const { principal } = args;
  const { resolved, reader } = outcome;
  const { projectId, ...who } = reader;
  await insertEvents(
    db,
    resolved.secrets.map(({ ref }) => ({
      projectId,
      variableId: null,
      act: 'delivered' as const,
      key: ref,
      environment: resolved.environment,
      actorId: principal.userId,
      actorTokenId: principal.tokenId,
      agency: principal.agency,
      detail: {
        testingRead: {
          ...who,
          box: principal.deviceId,
          profile: resolved.profileId,
          environment: resolved.environment,
        },
      },
    })),
  );
  return outcome;
}

async function resolveRead(args: TestingRead): Promise<TestingSecretsOutcome> {
  const { principal, profileId } = args;
  if (args.jobId !== SELF_JOB && principal.deviceId) {
    const declared = await projectConfigPorts().declaredRunOfCall(principal, args.jobId);
    if (declared.kind === 'refused') {
      return refuse(
        403,
        DECLARED_RUN_REFUSAL[declared.reason],
        `${declared.detail} Nothing was read.`,
      );
    }
    if (declared.kind === 'run') return resolveForDeclaredRun({ ...args, run: declared });
  }
  const own = await credentialJob(principal, args.jobId);
  if (!own.ok) {
    // a master outside any job or run asks by name; project config grants (ISS-1659)
    if (
      principal.deviceId &&
      args.jobId === SELF_JOB &&
      own.refusal.code === 'TESTING_SECRETS_NOT_A_JOB_CREDENTIAL'
    ) {
      const master = await resolveForMaster({
        principal: { ...principal, deviceId: principal.deviceId },
        profileId,
        asked: args.asked,
        environment: args.environment ?? null,
        project: args.project ?? null,
      });
      if (master) return master;
    }
    if (principal.deviceId) return boxCallRefusal(own, args.jobId);
    return args.jobId === SELF_JOB ? own : boxlessCallRefusal(own, principal, args);
  }
  const { jobId } = own;

  const judging = await judgingJob(jobId);
  if (!judging.ok) return judging;
  const { job } = judging;

  const project = await readProjectConfig(job.projectId);
  if (!project) {
    return refuse(
      422,
      'TESTING_SECRETS_NO_PROJECT_DOCUMENT',
      `project ${job.projectId} declares no project document, so no environment names a testing profile.`,
    );
  }
  const judged = await judgedEnvironment(job.issueId, project.document, `job ${jobId}`, profileId, {
    named: args.environment ?? null,
  });
  if (!judged.ok) return judged;
  const { environment, testing } = judged;
  if (testing !== profileId) {
    return refuse(
      422,
      'TESTING_PROFILE_NOT_NAMED',
      profileNotNamedSaid(`job ${jobId}`, judged, profileId),
    );
  }

  const refs = await profileRefs(
    job.projectId,
    profileId,
    `environment \`${environment}\` names`,
    args.asked,
  );
  if (!refs.ok) return refs;
  const { wanted } = refs;

  const values = await decryptedValues(job.projectId, profileId, wanted, environment);
  if (!values.ok) return values;
  const { secrets } = values;

  await projectConfigPorts().recordSecretResolve(jobId, {
    environment,
    profile: profileId,
    refs: wanted,
    tokenId: principal.tokenId,
    deviceId: principal.deviceId ?? null,
  });
  projectConfigPorts().rememberHandedOut(
    jobId,
    secrets.map((s) => s.value),
  );
  return {
    ok: true,
    reader: {
      projectId: job.projectId,
      reader: 'job',
      session: null,
      job: jobId,
      ...(job.issueId ? { issue: job.issueId } : {}),
    },
    resolved: {
      jobId,
      environment,
      profileId,
      secrets,
      deployment: judgedDeployment(project.document, environment),
    },
  };
}

/**
 * What a box's credential that names no job is told. Its `self` is no job, and an id core holds no
 * run of is most often a run declared seconds ago: the box records a declaration at core on its
 * next sweep, not at `forge-runner run declare` (catalog-fe ISS-39, run ff22a502, 2026-10-30, read
 * before that sweep and closed as never started).
 */
export function boxCallRefusal(refused: Refused, asked: string): Refused {
  if (refused.refusal.code !== 'TESTING_SECRETS_NOT_A_JOB_CREDENTIAL') return refused;
  if (asked === SELF_JOB) {
    return refuse(
      403,
      'TESTING_SECRETS_NOT_A_JOB_CREDENTIAL',
      `${refused.refusal.message} A master outside any job or run asks as itself, under the box's credential of a live master of the project: \`environment=<name>\` of an environment whose \`testing\` names the profile (and \`project=<uuid>\` where the credential names no one project). Project config grants it and the grant is recorded. Under a box's credential \`self\` names no job; call with the declared run's id in place of \`self\`. Sent with \`forge-runner api\` from inside a declared run's own checkout, \`self\` arrives here as that run's id; it arrived as \`self\`, so the call came from no checkout an open run on this box was declared over, or from a runner that does not name the run.`,
    );
  }
  return refuse(
    409,
    'TESTING_SECRETS_RUN_NOT_RECORDED',
    `core holds no run this box declared under ${asked}, and this credential runs no job. A run is recorded at core when its box opens its session: before \`forge-runner run declare\` answers (ISS-1036), or by an older box's next sweep, seconds after (the runner log then says \`[run-record] run ${asked} is now core session …\`): read again with the same id once it has, and dispatch the judge after that read. An id that stays unrecorded is no run of this box: a run declared on another box is read under that box's credential. Nothing was read.`,
    { asked },
  );
}

/**
 * What a credential carrying no box is told when the id it sends is a run a master declared: a
 * declared run reads under its box's credential, so the refusal names that box and the call that
 * goes out on it (adminhub-api FB-379, run 1951bc09, 2026-10-30: a qa run's read went out on a
 * credential with no box and was told only the generic shape).
 */
export async function boxlessCallRefusal(
  refused: Refused,
  principal: PatPrincipal,
  args: { jobId: string; profileId: string },
): Promise<Refused> {
  if (refused.refusal.code !== 'TESTING_SECRETS_NOT_A_JOB_CREDENTIAL') return refused;
  const run = await projectConfigPorts().declaredRunElsewhere(principal, args.jobId);
  if (!run) return refused;
  const over = run.keys.length > 0 ? ` over ${run.keys.join(', ')}` : '';
  return refuse(
    403,
    'TESTING_SECRETS_NOT_A_JOB_CREDENTIAL',
    `${args.jobId} is a run declared on box ${run.box}${over}, and this credential carries no box, so it reads under no run: a declared run reads its testing secrets under its box's credential. Send the same call from a pane on ${run.box}: \`forge-runner api jobs/${args.jobId}/testing-profiles/${args.profileId}/secrets\` goes out on that pane's checkout credential, which carries the box. A personal token, or $FORGE_PAT outside such a pane, carries none. Nothing was read.`,
  );
}

export const DECLARED_RUN_REFUSAL = {
  ended: 'TESTING_SECRETS_RUN_ENDED',
  queued: 'TESTING_SECRETS_RUN_NOT_ADMITTED',
  foreign: 'TESTING_SECRETS_FOREIGN_RUN',
} as const satisfies Record<string, TestingSecretsRefusalCode>;

/**
 * A run a master declared on the caller's box: the runs a master declares execute in its pane under
 * the box's own credential, so the call names the run, and core's record of that run on that box
 * binds the read to its project and the issues it was declared over (adminhub-fe ISS-68's stg
 * judges, 2026-10-27). Its environment is the one deploying the branch an issue of the run landed
 * on, as for a job, or, where an issue carries no merge mark at all, the one the project is judged
 * on (ISS-1379); the read is audited on that issue and its values scrubbed from what the run's
 * session posts.
 */
async function resolveForDeclaredRun(args: {
  principal: PatPrincipal;
  profileId: string;
  asked: SecretChoice | null;
  environment?: string | null;
  run: DeclaredRun;
}): Promise<TestingSecretsOutcome> {
  const { principal, profileId, run } = args;
  const judge = `run ${run.runId}`;
  const over = run.issueIds.length === 0 ? run.requirements : [];
  if (run.issueIds.length === 0 && over.length === 0 && !run.review) {
    const master = await resolveForMaster({
      principal: { ...principal, deviceId: principal.deviceId ?? '' },
      profileId,
      asked: args.asked,
      environment: args.environment ?? null,
      project: run.projectId,
      run: run.runId,
    });
    if (master) return master;
  }
  if (args.environment && (run.review || over.length > 0)) {
    const at = run.review
      ? 'for review, with the one profile its declaration names'
      : `at ${over.join(', ')}, where its delivering issues' landing names it`;
    return refuse(
      422,
      'TESTING_ENVIRONMENT_NOT_JUDGED',
      `${judge} named environment \`${args.environment}\`, and it was declared ${at}: only a run over an issue whose work has not landed names the environment it reads. Read again without \`environment\`. Nothing was read.`,
      { named: args.environment },
    );
  }
  if (run.review) return resolveForReviewRun({ ...args, review: run.review });
  // a run declared over requirements names no issue by design (ISS-735), so no issue walk names it
  if (over.length > 0) return resolveForRequirementRun(args);
  const project = await readProjectConfig(run.projectId);
  if (!project) {
    return refuse(
      422,
      'TESTING_SECRETS_NO_PROJECT_DOCUMENT',
      `project ${run.projectId} declares no project document, so no environment names a testing profile.`,
    );
  }
  type Judged = Awaited<ReturnType<typeof judgedEnvironment>>;
  let judged: Judged | null = null;
  let issueId: string | null = null;
  // an issue with nothing landed is judged where the project is (ISS-1379); a landing still wins
  let unlanded: { read: Judged; id: string } | null = null;
  for (const id of run.issueIds) {
    const read = await judgedEnvironment(id, project.document, judge, profileId, {
      unmarked: 'judging',
      named: args.environment ?? null,
    });
    if (read.ok && read.testing === profileId) {
      if (read.basis !== 'landing' && read.basis !== 'release') {
        unlanded ??= { read, id };
        continue;
      }
      judged = read;
      issueId = id;
      break;
    }
    if (!judged || (!judged.ok && read.ok)) judged = read;
  }
  if (!issueId && unlanded) {
    judged = unlanded.read;
    issueId = unlanded.id;
  }
  if (!judged) {
    return refuse(
      422,
      'TESTING_SECRETS_NOT_LANDED',
      `${judge} was declared over no issue of project ${run.projectId}, so no landed work names the environment it judges.`,
    );
  }
  if (!judged.ok) return judged;
  if (!issueId) {
    return refuse(422, 'TESTING_PROFILE_NOT_NAMED', profileNotNamedSaid(judge, judged, profileId));
  }
  const { environment, basis } = judged;

  const refs = await profileRefs(
    run.projectId,
    profileId,
    `environment \`${environment}\` names`,
    args.asked,
  );
  if (!refs.ok) return refs;
  const values = await decryptedValues(run.projectId, profileId, refs.wanted, environment);
  if (!values.ok) return values;

  await projectConfigPorts().recordRunSecretResolve({
    issueId,
    sessionId: run.sessionId,
    runId: run.runId,
    deviceId: principal.deviceId ?? '',
    environment,
    basis,
    profile: profileId,
    refs: refs.wanted,
    tokenId: principal.tokenId,
  });
  projectConfigPorts().rememberHandedOut(
    run.sessionId,
    values.secrets.map((v) => v.value),
  );
  return {
    ok: true,
    reader: {
      projectId: run.projectId,
      reader: 'run',
      session: run.sessionId,
      run: run.runId,
      issue: issueId,
    },
    resolved: {
      jobId: null,
      run: { session: run.sessionId, id: run.runId },
      environment,
      profileId,
      secrets: values.secrets,
      deployment: judgedDeployment(project.document, environment),
    },
  };
}
