// What the jobs kernel needs from the modules above it, handed in by the process entry at boot
// (ADR 0008: a kernel imports only kernel and platform modules). Read only inside a call, never at
// import, so an unprovided port fails the call that needed it and names the provide it lacked.

import type { ContentLanguageRecord } from '@forge/contracts/content-language';
import type { PreambleBlock } from '@forge/contracts/jobs';
import type { DispatchState, PolicyStateSource } from '@forge/contracts/project-config';
import type { RunContextSource } from '@forge/contracts/run-context';
import type { Db } from '../db/client.js';
import type {
  JobType,
  SkillActivityEventType,
  SkillActivityOutcome,
  SkillActivityTrigger,
} from '../db/schema.js';
import { portSlot } from '../lib/port-slot.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** A drizzle executor: the base `db` or a transaction handle. */
export type SkillActivityExecutor = Db | Tx;

export interface RecordSkillActivityEventInput {
  eventType: SkillActivityEventType;
  /** `human:<user>` | `agent:master` | `system:seeder` | `runner:<device>`. */
  actor: string;
  trigger: SkillActivityTrigger;
  packetId?: string;
  projectId?: string;
  skillId?: string;
  deviceId?: string;
  beforeHash?: string;
  afterHash?: string;
  deltaSummary?: string;
  reason?: string;
  outcome?: SkillActivityOutcome;
}

/** The skills domain's audit trail, written inside the caller's transaction. */
interface SkillActivityPort {
  recordSkillActivityEvent(
    executor: SkillActivityExecutor,
    input: RecordSkillActivityEventInput,
  ): Promise<void>;
}

/** The project's policy document, read as the state one dispatch runs under. */
interface DispatchPolicyPort {
  /**
   * Throws the policy refusal when the project has no policy, or its policy leaves out the state
   * the work is for.
   */
  dispatchState(
    projectId: string,
    wanted: { status: string | null; from: Exclude<PolicyStateSource, 'entry'> },
  ): Promise<DispatchState>;
}

/** A requirement a job's issue delivers, as the design domain loaded it; jobs reads these fields. */
export interface GivenRequirement {
  key: string;
  /** The project holding it, whose data policy its text leaves under: a sibling's where the issue delivers one. */
  projectId: string;
  text: string;
  pins: readonly unknown[];
}

/**
 * The design and contract context a job's issue reaches. Each loaded value is opaque here and handed
 * back to the function that renders or records it.
 */
interface JobContextPort {
  loadArtifactContext(issueId: string): Promise<readonly unknown[]>;
  renderArtifactContext(loaded: readonly unknown[]): string | null;
  loadRequirementContext(
    issueId: string,
    mockupsWithheld: boolean,
  ): Promise<GivenRequirement | null>;
  issueMockupsOf(issueId: string): Promise<readonly unknown[]>;
  renderIssueMockups(rows: readonly unknown[], withheld: boolean): string | null;
  loadPinnedContracts(key: string, pins: readonly unknown[]): Promise<readonly unknown[]>;
  renderPinnedContracts(key: string, loaded: readonly unknown[]): string | null;
  pathsNamedIn(text: string): string[];
  loadContractContext(projectId: string, paths: readonly string[]): Promise<readonly unknown[]>;
  renderContractContext(loaded: readonly unknown[]): string | null;
  recordArtifactContext(
    agentSessionId: string,
    loaded: readonly unknown[],
    source: string,
    requirement?: GivenRequirement | null,
    contracts?: readonly unknown[],
  ): Promise<void>;
  recordContractContext(
    agentSessionId: string,
    loaded: readonly unknown[],
    source: string,
  ): Promise<void>;
  /** Records the rules and lessons a job's prompt carried against its session (ISS-1065); never throws. */
  recordCarried(
    run: { projectId: string; sessionId: string; issueIds: readonly string[] },
    carried: readonly RunContextSource[],
  ): void;
}

/** One MCP server a granted integration binding produced. */
export interface ProducedMcpServer {
  name: string;
  bindingId: string;
}

/** The hold one prepare took: the session it holds the job for, stamped at `heldAt` (ISS-1651). */
export interface PrepareHold {
  sessionId: string;
  heldAt: Date;
}

interface JobsPorts {
  /** The pipeline preamble one step's job runs under, measured per block. */
  buildPipelinePreamble(
    projectId: string,
    opts: { step: JobType; policy: DispatchState; issueId: string | null },
  ): Promise<{
    content: string;
    blocks: PreambleBlock[];
    contentLanguage?: ContentLanguageRecord;
    carried: RunContextSource[];
  }>;
  skillActivity: SkillActivityPort;
  dispatchPolicy: DispatchPolicyPort;
  jobContext: JobContextPort;
  vault: { isVaultConfigured(): boolean; decryptSecret(enc: Buffer): string };
  orgSecretValues(projectId: string, refs: ReadonlySet<string>): Promise<Buffer[]>;
  mcpServers: {
    applyGrantedMcpServers(
      projectId: string,
      deviceId?: string,
    ): Promise<{ map: Record<string, unknown> | null; produced: ProducedMcpServer[] }>;
  };
  /**
   * The credential section a claimed `steward` job's brief ends with (REQ-48): the steward account's
   * token, minted at the claim so it is never stored with the job.
   */
  stewardJobCredential(
    job: { id: string; projectId: string; payload: unknown },
    hold: PrepareHold,
  ): Promise<string>;
  /**
   * Revoke, in the caller's transaction, every live steward token a job that never started was
   * handed: a no-op for any other type (ISS-1651).
   */
  revokeUnstartedJobTokens(
    tx: Db | Tx,
    job: { id: string; projectId: string; type: string },
  ): Promise<void>;
  /**
   * Refuses by name unless `sessionId` is a live master session on the box for the project: the
   * session a box's pool prepare asks under, which is what lets it fail a queued job it could not
   * prepare (ISS-1651).
   */
  assertMasterSessionHeld(args: {
    deviceId: string;
    sessionId: string;
    projectId: string;
    live: boolean;
  }): Promise<void>;
  /**
   * The brief a job of a type whose method lives in core is given at its claim, written from the
   * method as it stands now (ISS-865); null where the type keeps the brief it was queued with. A
   * retry copies its payload, so without this a brief its tools outlived is replayed every attempt.
   */
  currentBrief(job: { type: string; projectId: string; payload: unknown }): Promise<string | null>;
  retryStewardJob(
    job: { id: string; projectId: string; payload: unknown; status: string },
    alongside: (tx: Tx, jobId: string) => Promise<void>,
  ): Promise<
    | { ok: true; jobId: string }
    | { ok: false; code: 'JOB_RETRY_SUBJECT_BUSY' | 'JOB_RETRY_NOT_RETRIED_HERE'; detail: string }
  >;
  /** Re-dispatches a schedule's session on another box after a failover-class failure. */
  redispatchScheduleSessionOnFailover(
    sessionId: string,
    opts?: { failureClass?: string | null },
  ): Promise<{ ok: boolean; status: string; sessionId?: string; deviceId?: string }>;
}

const slot = portSlot<JobsPorts>('jobs', 'provideJobsPorts');
export const provideJobsPorts = slot.provide;
export const jobsPorts = slot.get;
