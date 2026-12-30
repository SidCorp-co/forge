// What the agent-sessions kernel needs from the modules above it, handed in by the process entry at
// boot (ADR 0008: a kernel imports only kernel and platform modules, never an adapter). Read only
// inside a call, never at import.

import type { ContentLanguageView } from '@forge/contracts/content-language';
import type { PatPermission } from '../credentials/pat-permissions.js';
import type { TurnAuthority, TurnCredential } from '../credentials/turn-credential.js';
import type { Tx } from '../db/client.js';
import type { KernelExecutor } from '../db/kernel-marker.js';
import type { MemberLens } from '../db/schema.js';
import type { OrgAgentKind } from '../db/schema-org-agent-accounts.js';
import type { EgressScope } from '../lib/data-egress.js';
import { portSlot } from '../lib/port-slot.js';
import type { KernelActor } from '../lifecycle/index.js';

/** The blob store attachment bytes live in. */
interface AttachmentStore {
  get(path: string): Promise<Buffer>;
  put(key: string, bytes: Buffer, mime: string): Promise<{ path: string }>;
}

interface AgentSessionsPorts {
  /** The preamble an interactive session on this project starts with. */
  buildChatPreamble(
    projectId: string,
    userId?: string | null,
    forceLenses?: readonly MemberLens[] | null,
  ): Promise<string>;
  /** The tool reference a resumed chat turn is handed as its system prompt, taught for its project. */
  toolReference(projectId: string): Promise<string>;
  attachments(): AttachmentStore;
  /** The deployment's fast model; null when none is configured or the call failed. */
  callFastModel(scope: EgressScope, prompt: string, maxTokens: number): Promise<string | null>;
  /** The characters of `rendered` in a script `source` does not license. */
  foreignScriptChars(rendered: string, source: string): string[];
  readContentLanguage(projectId: string): Promise<ContentLanguageView>;
  /** The project's registered skills after shadowing, as a session may run them. */
  resolveRegisteredEffectiveSkills(
    projectId: string,
  ): Promise<readonly { name: string; installOnly: boolean }[]>;
  /** Settles the schedule fires the ending sessions ran, inside the session move's transaction. */
  settleSessionFires(
    exec: KernelExecutor,
    args: {
      sessionIds: readonly string[];
      sessionStatus: string;
      actor: KernelActor;
      source: string;
    },
  ): Promise<void>;
  /** Voids the open questions of a cancelled run, inside the cancel's own transaction. */
  voidCancelledRunQuestions(
    exec: KernelExecutor,
    args: {
      issueId: string | null;
      sessionIds: readonly string[];
      reason: string;
      actor: KernelActor;
      source: string;
    },
  ): Promise<string[]>;
  /** Re-dispatches a schedule's session on another box after a failover-class failure. */
  redispatchScheduleSessionOnFailover(
    sessionId: string,
    opts?: { failureClass?: string | null },
  ): Promise<{ ok: boolean; status: string }>;
  /** The user holding the box's live personal access token, or null when none is live. */
  deviceHolderUserId(deviceId: string): Promise<string | null>;
  /** Records an intervention on the job's event history, inside the caller's transaction. */
  insertInterventionEvent(
    tx: Tx,
    input: {
      jobId: string;
      issueId: string | null;
      action: 'cancel' | 'resume' | 'answer' | 'inject';
      actorUserId: string;
      reason: string;
      source: 'rest' | 'mcp';
      previousStatus: string;
    },
  ): Promise<void>;
  /** The MCP servers a chat turn on this project hands its box. */
  resolveSessionMcpServers(
    projectId: string,
  ): Promise<{ mcpServers: Record<string, unknown> | null }>;
  /** Whether the box's socket is open now; the WebSocket door answers it. */
  boxIsListening(deviceId: string): boolean;
  /** A turn frame handed to the box now, never written down (it carries a live credential); how many sockets took it. */
  sendToBoxNow(deviceId: string, envelope: { event: string; data: unknown }): number;
  mintAgentTurnCredential(args: {
    kind: OrgAgentKind;
    authority: TurnAuthority;
    menu?: readonly PatPermission[];
    name?: string;
    deviceId?: string | null;
    ttlMs: number;
  }): Promise<TurnCredential>;
  /** `data` with every secret handed out to the session's jobs replaced. */
  scrubSessionOutput<T>(sessionId: string, data: T): Promise<T>;
}

const slot = portSlot<AgentSessionsPorts>('agent-sessions', 'provideAgentSessionsPorts');
export const provideAgentSessionsPorts = slot.provide;
export const agentSessionsPorts = slot.get;
