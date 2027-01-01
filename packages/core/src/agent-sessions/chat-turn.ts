import { randomUUID } from 'node:crypto';
import {
  CONTENT_LANGUAGE_KEY,
  type ContentLanguageContext,
  type ContentLanguageView,
  contentLanguageBlock,
  contentLanguageRecord,
} from '@forge/contracts/content-language';
import { isSlashCommandSkillName } from '@forge/contracts/skills';
import { eq, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { agentSessions, type MemberLens, type ModelTier, memberLenses } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { maskSensitive } from '../lib/sensitive-mask.js';
import { type KernelActor, movedRow } from '../lifecycle/index.js';
import { assertRunAcceptsWork, insertOneShotRun, openOneShotRun } from '../pipeline/index.js';
import { listSessionAttachmentsByIds, type SessionAttachmentRef } from './attachment-service.js';
import { applyAutoTitleAsync } from './auto-title.js';
import { broadcastSession, broadcastTurnAppended } from './broadcast.js';
import { type CheckoutView, checkoutFields, requireCheckoutView } from './chat-checkout.js';
import {
  type ChatClient,
  noClaudeClient,
  requireConfiningBox,
  requireListeningBox,
} from './chat-device.js';
import { runsConfined } from './chat-door.js';
import { movedNotice, turnCheckout } from './chat-turn-checkout.js';
import { credentialOf, failUndelivered } from './chat-turn-unsent.js';
import { stripSystemNoise } from './content-filter.js';
import { agentSessionsPorts } from './ports.js';
import { refuseSession } from './refusals.js';
import { pickRoomModel } from './room-model.js';
import { seedTurn } from './session-events.js';
import type { AgentSessionPatch } from './session-failure.js';
import { readSessionModel } from './session-model.js';
import { transitionSessions } from './session-transition.js';
import { readTranscript, type TranscriptEntry, writeTranscript } from './turns-helpers.js';

type AgentSessionRow = typeof agentSessions.$inferSelect;

export function deriveChatTitle(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  return collapsed.length > 80 ? `${collapsed.slice(0, 79)}…` : collapsed;
}

function isPlaceholderTitle(title: string | null | undefined): boolean {
  const t = title?.trim();
  return !t || t === 'Chat';
}

function readLensOverride(metadata: unknown): MemberLens[] | null {
  const value = (metadata as { lensOverride?: unknown } | null)?.lensOverride;
  if (!Array.isArray(value)) return null;
  const known = new Set<string>(memberLenses);
  return value.filter((l): l is MemberLens => typeof l === 'string' && known.has(l));
}

const MAX_REHYDRATION_CHARS = 12_000;

const TYPE_LABEL: Readonly<Record<string, string>> = {
  user: 'User',
  assistant: 'Assistant',
  system: 'System',
  tool_use: 'Tool',
  tool_result: 'Tool',
};

export function buildRehydrationBlock(
  prev: ReadonlyArray<{ type?: string; content?: unknown }>,
): string {
  if (!prev.length) return '';
  const kept: string[] = [];
  let total = 0;
  for (let i = prev.length - 1; i >= 0; i--) {
    const m = prev[i];
    if (!m) continue;
    const role = (m.type && TYPE_LABEL[m.type]) ?? m.type ?? '?';
    const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
    const line = `${role}: ${content}`;
    if (kept.length && total + line.length > MAX_REHYDRATION_CHARS) break;
    kept.push(line);
    total += line.length;
  }
  kept.reverse();
  return `[This is a cold start; the previous local process context is unavailable. The prior conversation transcript follows — treat it as the established history and continue seamlessly.]\n\n${kept.join('\n\n')}\n\n[End of prior transcript. Continue with the new message below.]\n\n`;
}

interface CreateChatSessionArgs {
  projectId: string;
  userId: string | null;
  title?: string | null;
  deviceId?: string | null;
  repoPath?: string | null;
  claudeSessionId?: string | null;
  metadata?: Record<string, unknown> | null;
  parentSessionId?: string | null;
  runKind?: 'interactive' | 'system';
  runMetadata?: Record<string, unknown>;
}

export async function createChatSessionRow(args: CreateChatSessionArgs): Promise<AgentSessionRow> {
  const run = await openOneShotRun({
    projectId: args.projectId,
    kind: args.runKind ?? 'interactive',
    ...(args.runMetadata ? { metadata: args.runMetadata } : {}),
  });
  const metadata =
    args.runKind === 'system' ? { ...(args.metadata ?? {}), unattended: true } : args.metadata;
  const [row] = await db
    .insert(agentSessions)
    .values({
      projectId: args.projectId,
      userId: args.userId,
      deviceId: args.deviceId ?? null,
      pipelineRunId: run.id,
      title: args.title ?? null,
      repoPath: args.repoPath ?? null,
      claudeSessionId: args.claudeSessionId ?? null,
      kind: 'chat',
      parentSessionId: args.parentSessionId ?? null,
      metadata: (metadata ?? null) as never,
    })
    .returning();
  if (!row) throw new Error('agent_sessions: insert returned no row');
  return row;
}

export interface DispatchChatTurnArgs {
  session: AgentSessionRow;
  project: { id: string; slug: string };
  client: ChatClient;
  message: string;
  claudeSessionId?: string | null;
  attachmentIds?: string[] | undefined;
  preBuilt?: boolean;
  /** The language a pre-built prompt told the session, recorded as a cold start records its own. */
  told?: { language: ContentLanguageView; context: ContentLanguageContext } | undefined;
  forceLenses?: readonly MemberLens[] | null;
  broadcastEvent?: 'agent-session.created' | 'agent-session.updated';
  skillName?: string | null;
  model?: ModelTier | null | undefined;
  credential?: string | (() => Promise<string>) | undefined;
  actor?: KernelActor | undefined;
  checkout?: CheckoutView | undefined;
}

async function coldStartPrompt(args: DispatchChatTurnArgs, plan: TurnPlan): Promise<string> {
  const { language } = plan;
  let prompt = plan.message;
  if (!args.preBuilt) {
    const languageSection = language ? `${contentLanguageBlock(language, 'chat')}\n\n---\n\n` : '';
    const history = buildRehydrationBlock(plan.prevMessages);
    let preamble = '';
    try {
      preamble = await agentSessionsPorts().buildChatPreamble(
        args.project.id,
        args.session.userId,
        args.forceLenses ?? readLensOverride(args.session.metadata),
      );
    } catch (err) {
      logger.error(
        { err, sessionId: args.session.id, projectId: args.project.id },
        'chat-turn: the project preamble could not be built; the cold start goes without it',
      );
    }
    prompt = preamble + languageSection + history + plan.message;
  }
  return args.skillName ? `/${args.skillName}\n${prompt}` : prompt;
}

async function liveRunFor(
  tx: Tx,
  session: Pick<AgentSessionRow, 'pipelineRunId' | 'projectId'>,
): Promise<string> {
  const runId = session.pipelineRunId;
  const [run] = (await tx.execute(
    sql`SELECT status, kind FROM pipeline_runs WHERE id = ${runId} FOR SHARE`,
  )) as unknown as Array<{ status: string; kind: string }>;
  if (!run || run.status === 'running' || run.status === 'paused') return runId;
  if (run.kind !== 'interactive' && run.kind !== 'system') {
    await assertRunAcceptsWork(tx, runId);
    return runId;
  }
  const next = await insertOneShotRun(tx, {
    projectId: session.projectId,
    kind: run.kind,
    metadata: { followsRun: runId },
  });
  return next.id;
}

interface TurnPlan {
  deviceId: string;
  migrated: boolean;
  repoPath: string;
  movedFrom: string | null;
  notices: TranscriptEntry[];
  message: string;
  attachments: SessionAttachmentRef[];
  prevMessages: TranscriptEntry[];
  userMessage: TranscriptEntry;
  now: Date;
  claudeSessionId: string | null;
  resumable: boolean;
  model: ReturnType<typeof readSessionModel> | string;
  fellBack: boolean;
  language: ContentLanguageView | null;
  languageContext: ContentLanguageContext;
  confined: boolean;
  ungated: boolean;
  keepResident: boolean;
  /** A schedule fire's session: its box says what the session's worktrees hold once its process ends (ISS-2284 c129). */
  reportLeftWork: boolean;
  checkout: CheckoutView | null;
}

async function planTurn(args: DispatchChatTurnArgs): Promise<TurnPlan> {
  const { session, client } = args;
  const { deviceId } = client;
  if (!deviceId) throw noClaudeClient('session');
  const migrated = !!client.migrated;
  const { message } = args;
  const { repoPath, movedFrom } = await turnCheckout(session, args.project.id, deviceId, migrated);
  // a turn no socket of the box would receive is refused before anything is written
  requireListeningBox(deviceId);
  const confined = runsConfined(session);
  if (confined) await requireConfiningBox(deviceId);
  const ungated = Boolean((session.metadata as { pocRoom?: unknown } | null)?.pocRoom);
  const keepResident = Boolean((session.metadata as { supportRoom?: unknown } | null)?.supportRoom);
  const checkout = args.checkout ?? null;
  if (checkout) {
    await requireCheckoutView(checkout, { sessionId: session.id, deviceId, confined });
  }

  const attachments = args.attachmentIds?.length
    ? await listSessionAttachmentsByIds(session.id, args.attachmentIds)
    : [];
  const prevMessages = await readTranscript(session.id);
  const now = new Date();
  const notices = movedFrom ? [movedNotice(movedFrom, repoPath, now)] : [];
  if (movedFrom) {
    logger.info(
      { sessionId: session.id, deviceId, from: movedFrom, to: repoPath },
      'chat-turn: the binding names another checkout now; the session moves to it and starts fresh',
    );
  }
  const userMessage: TranscriptEntry = {
    id: randomUUID(),
    type: 'user',
    content: message,
    timestamp: now.getTime(),
    ...(attachments.length ? { attachments } : {}),
  };

  const claudeSessionId = args.claudeSessionId ?? session.claudeSessionId ?? null;
  // Claude Code keeps a conversation under the directory it ran in, so a moved one cannot resume
  const resumable = !!claudeSessionId && !migrated && !movedFrom;
  // a support room's agent runs on the one pinned model, whatever the caller or the row asks: with none named the box ran its own default
  const roomModel = keepResident ? pickRoomModel(now) : null;
  const model = roomModel
    ? roomModel.model
    : args.model === undefined
      ? readSessionModel(session.metadata)
      : (args.model ?? 'default');
  if (args.skillName && !isSlashCommandSkillName(args.skillName)) {
    throw new Error(`dispatchChatTurn: invalid skillName '${args.skillName}'`);
  }

  // a cold start is where core writes the prompt, so it is where the session is told its content language; a resumed or pre-built turn keeps what it was told
  const language = args.told
    ? args.told.language
    : !resumable && !args.preBuilt
      ? await agentSessionsPorts().readContentLanguage(args.project.id)
      : null;

  return {
    deviceId,
    migrated,
    repoPath,
    movedFrom,
    notices,
    message,
    attachments,
    prevMessages,
    userMessage,
    now,
    claudeSessionId,
    resumable,
    model,
    fellBack: roomModel?.fellBack ?? false,
    language,
    languageContext: args.told?.context ?? 'chat',
    confined,
    ungated,
    keepResident,
    reportLeftWork: Boolean(
      (session.metadata as { scheduleRunId?: unknown } | null)?.scheduleRunId,
    ),
    checkout,
  };
}

/** The keys merge into the row's metadata as it stands when the turn writes, so a sketch's `asked` appended meanwhile survives. */
function sessionPatch(
  args: DispatchChatTurnArgs,
  plan: TurnPlan,
): { patch: AgentSessionPatch; metadata: Record<string, unknown>; fallbackTitle: string | null } {
  const { session } = args;
  const { deviceId, now, language } = plan;
  const patch: AgentSessionPatch = {
    lastHeartbeatAt: now,
    updatedAt: now,
    startedAt: session.startedAt ?? now,
    failureReason: null,
    repoPath: plan.repoPath,
  };
  if (session.deviceId !== deviceId) patch.deviceId = deviceId;
  if (plan.migrated || plan.movedFrom) patch.claudeSessionId = null;

  const metadata: Record<string, unknown> = { deviceId };
  if (args.model !== undefined && !plan.keepResident) metadata.model = args.model ?? 'default';
  if (plan.keepResident) metadata.answeringModel = plan.model;
  if (plan.keepResident) metadata.answeringModelFellBack = plan.fellBack;
  if (language) {
    metadata[CONTENT_LANGUAGE_KEY] = contentLanguageRecord(
      language,
      plan.languageContext,
      language.revision,
    );
  }
  if (!plan.resumable && args.skillName) {
    metadata.pendingSkillName = args.skillName;
    metadata.pendingSkillBaselineCount = plan.prevMessages.length + 1;
  }

  const fallbackTitle =
    plan.prevMessages.length === 0 && isPlaceholderTitle(session.title)
      ? deriveChatTitle(stripSystemNoise(args.message)) || null
      : null;
  if (fallbackTitle) patch.title = fallbackTitle;
  return { patch, metadata, fallbackTitle };
}

async function writeTurn(
  session: AgentSessionRow,
  actor: KernelActor | undefined,
  plan: TurnPlan,
  patch: AgentSessionPatch,
  metadata: Record<string, unknown>,
) {
  return db.transaction(async (tx) => {
    const pipelineRunId = await liveRunFor(tx, session);
    const [written] = await tx
      .update(agentSessions)
      .set({
        ...patch,
        pipelineRunId,
        metadata: sql`coalesce(${agentSessions.metadata}, '{}'::jsonb) || ${JSON.stringify(metadata)}::jsonb`,
      })
      .where(eq(agentSessions.id, session.id))
      .returning();
    if (!written) throw new Error('agent_sessions: update returned no row');
    // One session runs one turn at a time: the update above holds the row, so a racing second turn waits, reads `running` and rolls back before writing.
    if (written.status === 'running' || written.status === 'queued') {
      throw refuseSession(
        'SESSION_RUNNING',
        `session ${session.id} already runs a turn (${written.status}); a second turn is not started beside it`,
      );
    }
    movedRow(
      await transitionSessions(tx, {
        to: 'running',
        expect: written.status,
        where: eq(agentSessions.id, session.id),
        actor: actor ?? { type: 'system' },
        source: 'chat-turn',
        returning: ['id'],
      }),
    );
    const updated = { ...written, status: 'running' as const };
    const { appended } = await writeTranscript(tx, updated.id, [
      ...plan.prevMessages,
      ...plan.notices,
      plan.userMessage,
    ]);
    const seeded = await seedTurn(tx, updated.id, {
      priorMessages: plan.prevMessages,
      ...(plan.notices.length > 0 ? { notices: plan.notices } : {}),
      entry: plan.userMessage,
      at: plan.now,
    });
    return { updated, appended, eventSeqBase: seeded.lastSeq };
  });
}

async function boxFrame(
  args: DispatchChatTurnArgs,
  plan: TurnPlan,
  sessionId: string,
  eventSeqBase: number,
): Promise<{ event: string; data: Record<string, unknown> }> {
  const ports = agentSessionsPorts();
  const { mcpServers: mcpServersOverride } = await ports.resolveSessionMcpServers(args.project.id);
  const common = {
    sessionId,
    eventSeqBase,
    repoPath: plan.repoPath,
    projectSlug: args.project.slug,
    mcpServersOverride,
    ...(plan.model ? { model: plan.model } : {}),
    ...(plan.attachments.length ? { attachments: plan.attachments } : {}),
    ...(args.credential ? { forgeToken: args.credential } : {}),
    ...(plan.confined ? { confined: true } : {}),
    ...(plan.ungated ? { ungated: true } : {}),
    ...(plan.keepResident ? { keepResident: true } : {}),
    ...(plan.reportLeftWork ? { reportLeftWork: true } : {}),
    ...checkoutFields(plan.checkout),
  };
  if (plan.resumable) {
    const message = await maskSensitive(args.project.id, plan.message);
    return {
      event: 'agent:send',
      data: { ...common, message, claudeSessionId: plan.claudeSessionId },
    };
  }
  const words = await maskSensitive(args.project.id, {
    prompt: await coldStartPrompt(args, plan),
    systemPrompt: await ports.toolReference(args.project.id),
  });
  return {
    event: 'agent:start',
    data: { ...common, ...words, preBuilt: args.preBuilt ?? false },
  };
}

export async function dispatchChatTurn(args: DispatchChatTurnArgs): Promise<AgentSessionRow> {
  const plan = await planTurn(args);
  const { patch, metadata, fallbackTitle } = sessionPatch(args, plan);
  const { updated, appended, eventSeqBase } = await writeTurn(
    args.session,
    args.actor,
    plan,
    patch,
    metadata,
  );
  for (const t of appended) broadcastTurnAppended(updated, t);

  // the AI title upgrade runs outside the transaction and is never awaited
  if (fallbackTitle) {
    void applyAutoTitleAsync({ sessionId: updated.id, userMessage: args.message, fallbackTitle });
  }

  const credential = await credentialOf(args.credential, updated.id);
  const frame = await boxFrame({ ...args, credential }, plan, updated.id, eventSeqBase);
  if (agentSessionsPorts().sendToBoxNow(plan.deviceId, frame) === 0) {
    await failUndelivered(updated.id);
  }
  broadcastSession(updated, args.broadcastEvent ?? 'agent-session.updated');
  return updated;
}
