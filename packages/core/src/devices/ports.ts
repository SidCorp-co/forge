// What the devices kernel needs from the modules above it, handed in by the process entry at boot
// (ADR 0008: a kernel imports only kernel and platform modules, never an adapter or a domain). Read
// only inside a call, never at import.

import type { BoxMode, BoxState } from '@forge/contracts/boxes';
import type { BuilderLimit } from '@forge/contracts/delivery-policy';
import type { GateId, ResolvedGate } from '@forge/contracts/gate-profiles';
import type { PolicyRefusalCode } from '@forge/contracts/project-config';
import type { Tx } from '../db/client.js';
import { portSlot } from '../lib/port-slot.js';
import type { RefusalError } from '../lib/refusal.js';

/** A question a box asks on behalf of its master, as the device route validated it. */
interface DeviceQuestion {
  id: string;
  projectId: string;
  prompt: string;
  blockerKind: string;
  answer: unknown;
  [field: string]: unknown;
}

/** A notice posted on an issue by a box, screened and mirrored as any comment is. */
interface DeviceNotice {
  issueId: string;
  authorId: string;
  authorDeviceId: string;
  body: string;
}

interface DevicesPorts {
  /** The project's effective policy document, or null when it declares none. */
  readEffectivePolicy(projectId: string): Promise<{ document: unknown } | null>;
  /** Every gate's mode on the project under its gate profile (REQ-76). */
  readGateModes(projectId: string): Promise<Readonly<Record<GateId, ResolvedGate>>>;
  /** The refusal a dispatch against a project's policy is answered with. */
  policyRefusal(code: 'POLICY_UNDECLARED', projectId: string, status: string | null): RefusalError;
  policyRefusalOf(err: unknown): { code: PolicyRefusalCode; detail: string } | null;
  /** The refusal a dispatch at `status` would meet under `held`, or null when it would run. */
  policyGapOf(
    projectId: string,
    held: { document: unknown } | null,
    status: string,
  ): { code: PolicyRefusalCode; detail: string } | null;
  /** Throws the policy refusal when the project declares no policy. */
  requirePolicy(projectId: string): Promise<unknown>;
  /** Every pull request linked to each issue, open first, as the repository projection holds them. */
  readPullRequestsForIssues(issueIds: string[]): Promise<Map<string, unknown[]>>;
  readDeclaredSource(
    projectId: string,
  ): Promise<{ repository: string | null; defaultBranch: string | null }>;
  /**
   * Where a project's checkout clones its repository from: the host's own https URL, or Forge's git
   * relay where the binding's provider reaches git only through it (REQ-73 BC-5).
   */
  checkoutRemoteOf(projectId: string, repository: string): Promise<string>;
  /** Forge's git relay URL where the binding is relayed, else null: what `bind --path` points origin at. */
  relayRemoteOf(projectId: string, repository: string): Promise<string | null>;
  withDeclaredSource<T extends { projectId: string }>(
    rows: readonly T[],
  ): Promise<
    (T & {
      repository: string | null;
      baseBranch: string | null;
      workspaceSetup: string | null;
      /** The project's `execution.connectors` as declared, or null (REQ-142). */
      connectorPolicy: { allow?: string[] | undefined; deny?: string[] | undefined } | null;
    })[]
  >;
  projectsWithHostCredential(projectIds: string[]): Promise<Set<string>>;
  isHttpsGitUrl(url: string | null | undefined): boolean;
  channelRunnerHead(): string | null;
  cmpVersion(a: string, b: string): number;
  /** The orientation a box writes into a checkout of the project: the one affordances table and the project's always-applied rules. */
  checkoutOrientation(projectId: string, slug: string): Promise<string>;
  /** Records the rules and lessons that orientation carries against a run just opened (ISS-1065); never throws. */
  recordOrientationCarried(run: { projectId: string; deviceId: string; sessionId: string }): void;
  questions: {
    askQuestion(input: DeviceQuestion): Promise<{ id: string }>;
    registerWaiter(args: { questionId: string; deviceId: string; runId: string }): Promise<void>;
    waiterFor(args: { questionId: string; deviceId: string; runId: string }): Promise<unknown>;
    answerOf(questionId: string): Promise<unknown>;
    /** Tell the project's admins of a dialog the box answered on a resident session (ISS-1268 C2). */
    raiseSessionPrompt(raised: {
      projectId: string | null;
      ownerId: string;
      session: string;
      text: string;
      needs: string | null;
      by: 'catalog' | 'safe' | 'unread' | 'stuck' | 'parked';
      answer: string;
    }): Promise<'told' | 'nobody'>;
    /** End a relayed permission prompt nobody answered within the box's bound (ISS-1268 B3). */
    expirePermissionPrompt(args: {
      questionId: string;
      projectId: string;
      deviceId: string;
      waitedSeconds: number;
    }): Promise<{ id: string; status: 'void'; voidReason: string }>;
  };
  comments: {
    postIssueNotice(notice: DeviceNotice, tx?: Tx): Promise<unknown>;
    postIssueNoticeOnce(notice: DeviceNotice & { marker: string }): Promise<unknown | null>;
    latestIssueCommentWith(
      issueId: string,
      markers: readonly string[],
      tx?: Tx,
    ): Promise<string | null>;
  };
  /** The id of requirement `ref` (`REQ-76`) of the project, or null where it holds none (ISS-735). */
  requirementIdOf(projectId: string, ref: string): Promise<string | null>;
  /** The user a project's workspace handle acts as, minted when the project has none. */
  projectHandleUserId(tx: Tx, projectId: string): Promise<string>;
  /**
   * What each project bound to the box holds (`live`) and waits on (`waiting`, `urgent` where one is a
   * release follow-through) of its steward's runner jobs: runs on the box like any other (ISS-1255).
   */
  stewardSlotDemand(
    executor: Pick<Tx, 'execute'>,
    deviceId: string,
  ): Promise<Map<string, { live: number; waiting: number; urgent: boolean }>>;
  /** The project's own builder limit (`delivery.builders`, ISS-1662), or null where it sets none. */
  readBuilderLimit(projectId: string): Promise<BuilderLimit | null>;
  /** Every Forge Box on the device that is not closed or failed (ISS-1276), for the slot rule. */
  boxDemand(executor: Pick<Tx, 'execute'>, deviceId: string): Promise<BoxDemandRow[]>;
  /** A heartbeat stored the device's box health: allocate its waiting boxes and reconcile what it holds. */
  boxHealthBeat(deviceId: string): Promise<void>;
}

/** What the devices kernel needs to tell an owner of a failed master and wake a project's masters (ISS-1639). */
export interface MasterFailurePorts {
  /** Wake the masters placed for the project, as an arriving issue does (ISS-1639: after a re-login). */
  wakeMasters(projectId: string): Promise<unknown>;
  /** Tell the project's owner of a failure, once per `entityId` while it stands (ISS-1639). */
  tellOwner(notice: {
    projectId: string;
    entityId: string;
    reason: string;
    title: string;
    summary: string;
    nextStep: string;
  }): Promise<void>;
  tellChannel(notice: {
    projectId: string;
    key: string;
    lines: readonly string[];
    ask: string;
  }): Promise<unknown>;
  /** The channel notice `key` named no longer stands, so it lapses unanswered (FB-1727). */
  lapseChannel(notice: { projectId: string; key: string }): Promise<unknown>;
  /** Whether an issue a master may take waits past the holds Forge watches for it, and whether such a hold stands (FB-1735). */
  boardOf(projectId: string): Promise<{ waiting: boolean; quietlyHeld: boolean }>;
  /** The failure `entityId` named ended: its notice reads resolved. */
  untellOwner(entityId: string): Promise<unknown>;
  rewordOwner(notice: {
    entityId: string;
    title: string;
    summary: string;
    nextStep: string;
  }): Promise<number>;
}

/** One box the slot rule reads: who asked, what mode, where it stands, and when it was told to start. */
export interface BoxDemandRow {
  id: string;
  projectId: string | null;
  mode: BoxMode;
  state: BoxState;
  askedAt: Date;
  openedAt: Date | null;
}

const slot = portSlot<DevicesPorts>('devices', 'provideDevicesPorts');
export const provideDevicesPorts = slot.provide;
export const devicesPorts = slot.get;

const failureSlot = portSlot<MasterFailurePorts>(
  'devices master failures',
  'provideMasterFailurePorts',
);
export const provideMasterFailurePorts = failureSlot.provide;
export const masterFailurePorts = failureSlot.get;
