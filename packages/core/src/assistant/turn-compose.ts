// Composing one turn's reply: the egress gate, the transport's hooks, the model, and the screen.

import { codeAuthored, recordSilence } from '../conversations/index.js';
import { type TurnCredential, turnAuthorityRefusalOf } from '../credentials/turn-credential.js';
import type { ChatStreamEvent } from '../integrations/llm/index.js';
import { egressDeep } from '../lib/data-egress.js';
import { logger } from '../lib/logger.js';
import { repairIssueLinks } from '../messaging/reply-marks.js';
import { type AgreementGate, agreementGate } from './agreement/turn-gate.js';
import { correctFalseClaims } from './confab.js';
import { STOPPED_BY_A_PERSON, TURN_TIMED_OUT } from './conversation-stops.js';
import {
  type ExternalChatTurnArgs,
  type ExternalChatTurnResult,
  runExternalChatTurn,
} from './external-chat.js';
import { declinedTail, declinedTurn, screenedTurnReply } from './screened-reply.js';
import { type AwaitReplyCapture, awaitReplyCapture } from './tools/await-reply-tool.js';
import { type ChatToolset, mergeToolsets } from './tools/mcp-adapter.js';
import { cachedReads } from './tools/read-cache.js';
import { type RoomSendCapture, roomSendCapture } from './tools/room-send-tool.js';
import { type AnswerLanguage, answerLanguageOf } from './turn-asker.js';
import { type TurnFailureCause, turnFailureReason } from './turn-failure.js';
import type {
  ConversationTurnRequest,
  TurnHookContext,
  TurnInputs,
  TurnReply,
} from './turn-request.js';
import type { TurnBlockStage } from './turn-stage.js';
import { type TurnWrites, turnWrites } from './turn-writes.js';
import { voicedRefusal } from './voiced-refusal.js';

export interface TurnContext {
  req: ConversationTurnRequest;
  conversationId: string;
  abort: AbortController;
  setPhase: (phase: string) => void;
  credential: () => Promise<TurnCredential>;
  /** The turn's ledger once its toolset is built: what a partial reply names and the screen reads. */
  writes: TurnWrites | null;
  /** What the first attempt has streamed in its current round: the draft a failure still shows. */
  draft: { text: string };
  /** The blocks the turn draws, held until its reply is judged. */
  stage: TurnBlockStage;
}

/** Record a silence for this turn and close it as declined under `reason`. */
export async function silence(ctx: TurnContext, reason: string): Promise<TurnReply> {
  await recordSilence({
    conversationId: ctx.conversationId,
    projectId: ctx.req.venue.projectId,
    reason,
  });
  return { send: false, reason, ended: 'declined' };
}

/** What the turn is asked to answer in: the project's content language, else a hint from the question. */
export const answerInOf = (ctx: TurnContext): Promise<AnswerLanguage | null> =>
  answerLanguageOf(ctx.req.venue.projectId, ctx.req.message);

/** A turn that ended in an error: a coded failure the window records, never a silence it chose. */
async function failed(ctx: TurnContext, result: ExternalChatTurnResult): Promise<TurnReply> {
  const timedOut = ctx.abort.signal.reason === TURN_TIMED_OUT;
  const code = timedOut ? 'ASSISTANT_TURN_TIMED_OUT' : 'ASSISTANT_TURN_FAILED';
  const cause: TurnFailureCause = timedOut
    ? 'timeout'
    : result.errorSource === 'loop'
      ? 'crash'
      : 'provider';
  logger.warn(
    { ...ctx.req.log, code, cause, error: result.error },
    'conversations: the turn ended in an error before it answered',
  );
  return {
    send: false,
    ended: 'failed',
    code,
    cause,
    reason: turnFailureReason(code, ctx.req.handleName),
  };
}

/** Keep the text the current round streams, so a turn that breaks off can still show it. */
function drafting(ctx: TurnContext, next: ((event: ChatStreamEvent) => void) | undefined) {
  return (event: ChatStreamEvent): void => {
    if (event.type === 'chunk') ctx.draft.text += event.text;
    else if (event.type === 'tool_call' || event.type === 'round_retry') ctx.draft.text = '';
    next?.(event);
  };
}

const said = (text: string): TurnReply => ({
  send: true,
  message: codeAuthored(text),
  screenReplaced: false,
});

/** The attempt's toolset: the transport's tools, with this attempt's captures merged in front. */
function withCaptures(
  captures: readonly (RoomSendCapture | AwaitReplyCapture | null)[],
  tools: ChatToolset | undefined,
): ChatToolset | undefined {
  const own = captures.flatMap((c) => (c ? [c.toolset] : []));
  if (own.length === 0) return tools;
  return mergeToolsets(...own, ...(tools ? [tools] : []));
}

/**
 * The turn's toolset with its writes held for the person's agreement (REQ-30 BC-4): every write
 * the model calls becomes a proposal, written only when the person presses Record it on its card.
 */
function gateOf(ctx: TurnContext, inputs: TurnInputs): AgreementGate | null {
  const tools = cachedReads(ctx.conversationId, inputs.tools);
  if (!tools) return null;
  const { req } = ctx;
  return agreementGate(tools, {
    projectId: req.venue.projectId,
    conversationId: ctx.conversationId,
    personId: req.authority.userId,
    handleUserId: req.handleUserId ?? null,
    recordImages: inputs.recordImages,
  });
}

/** One `await_reply` capture per attempt, where the venue records asks; none elsewhere. */
const asksCapture = (req: ConversationTurnRequest): AwaitReplyCapture | null =>
  req.recordsAsks ? awaitReplyCapture() : null;

function hookOf(ctx: TurnContext): TurnHookContext {
  const { req } = ctx;
  return {
    setPhase: ctx.setPhase,
    signal: ctx.abort.signal,
    authority: req.authority,
    principalUserId: req.authority.userId,
    credential: ctx.credential,
    speakerUserId: req.speakerUserId === undefined ? req.authority.userId : req.speakerUserId,
    conversationId: ctx.conversationId,
    handleUserId: req.handleUserId ?? null,
    blockStage: ctx.stage.stage,
  };
}

/** The transport's inputs, or the code-authored line a refused authority earns. */
async function prepareInputs(
  ctx: TurnContext,
  hook: TurnHookContext,
): Promise<TurnInputs | TurnReply> {
  ctx.setPhase('prepare');
  try {
    return (await ctx.req.prepare?.(hook)) ?? {};
  } catch (err) {
    const refused = turnAuthorityRefusalOf(err);
    if (!refused) throw err;
    if (ctx.req.venue.adapter === 'web') return said(refused.message);
    const message = await voicedRefusal({
      projectId: ctx.req.venue.projectId,
      code: refused.code,
      said: ctx.req.message,
    });
    return message
      ? { send: true, message, screenReplaced: false }
      : { send: false, reason: `${refused.code}: the room is told nothing core wrote` };
  }
}

export async function composeReply(ctx: TurnContext): Promise<TurnReply> {
  const { req } = ctx;
  const hook = hookOf(ctx);

  // a conversation with a person is operational content (`lib/data-egress.ts`, surface
  // `conversation`): on a no_egress project no turn hands it to a model or a box, and the room is
  // told so by name instead of answered by one
  const gate = await egressDeep(
    req.venue.projectId,
    'conversation',
    null,
    `conversation ${ctx.conversationId}`,
  );
  if (!gate.ok) {
    return req.venue.adapter === 'web'
      ? said(`${gate.refusal.code}: ${gate.refusal.detail}`)
      : { send: false, reason: `${gate.refusal.code}: the room is told nothing core wrote` };
  }

  const early = await req.divertBeforeTurn?.(hook);
  if (early) return early;

  const inputs = await prepareInputs(ctx, hook);
  if ('send' in inputs) return inputs;
  const capture = req.sendMode === 'tool' ? roomSendCapture() : null;
  const asks = asksCapture(req);
  const agreement = gateOf(ctx, inputs);
  const writes = turnWrites(agreement?.tools);
  ctx.writes = writes;
  const held = () => (agreement?.heldThisTurn() ?? 0) > 0;

  ctx.setPhase('turn');
  const answerIn = await answerInOf(ctx);
  const turn: ExternalChatTurnArgs = {
    projectId: req.venue.projectId,
    adapter: req.venue.adapter,
    conversationId: ctx.conversationId,
    record: capture ? 'nothing' : req.questionAlreadyRecorded ? 'silence-only' : 'question-only',
    userId: req.authority.userId,
    userKey: req.speakerKey,
    speakerUserId: hook.speakerUserId,
    speakerLabel: req.speakerKey,
    persona: inputs.persona ?? null,
    conversationContext: inputs.conversationContext ?? null,
    pageContext: inputs.pageContext ?? null,
    tools: withCaptures([capture, asks], writes.tools),
    resolveImage: inputs.resolveImage,
    resolveDocument: inputs.resolveDocument,
    signal: ctx.abort.signal,
    message: req.message,
    ...(answerIn ? { replyLanguage: answerIn.language, replyLanguageBy: answerIn.by } : {}),
  };
  const first = await runExternalChatTurn({
    ...turn,
    questionInHistory: Boolean(req.questionAlreadyRecorded),
    images: inputs.images,
    ...(capture ? {} : { onTurnEvent: drafting(ctx, req.onTurnEvent) }),
  });

  // A stop that landed while the model was answering: a turn a person ended records, screens and
  // delivers nothing, and `runConversationTurn` closes the window as stopped.
  if (req.externalStop?.aborted) return { send: false, reason: STOPPED_BY_A_PERSON };

  const late = await req.divertAfterTurn?.(first, hook);
  if (late) return late;

  const settled = await settleFirst(ctx, first, capture);
  if ('send' in settled) return settled;
  const offered = (writes.tools?.tools ?? []).map((t) => t.function.name);
  return screenReply(ctx, settled, asks?.declared() ?? false, held, offered, (instruction) => {
    const again = capture ? roomSendCapture() : null;
    const asksAgain = asksCapture(req);
    const done = writes.doneSoFar();
    const drawn = ctx.stage.rewrite();
    const told = [instruction, drawn, done].filter((t): t is string => !!t).join('\n\n');
    return {
      again,
      asks: asksAgain,
      run: runExternalChatTurn({
        ...turn,
        tools: withCaptures([again, asksAgain], writes.tools),
        record: 'nothing',
        message: told,
        ...(capture ? {} : { priorRounds: first.rounds ?? [] }),
      }),
    };
  });
}

/** The first attempt's reply as the screen should see it, or how the turn already ended. */
async function settleFirst(
  ctx: TurnContext,
  first: ExternalChatTurnResult,
  capture: RoomSendCapture | null,
): Promise<ExternalChatTurnResult | TurnReply> {
  let result = first;
  if (capture) {
    if (result.terminal !== 'done') return await failed(ctx, result);
    const captured = capture.captured();
    if (captured === null) return silence(ctx, 'tool-not-called');
    result = { ...result, reply: captured };
  }
  result = { ...result, reply: correctFalseClaims(result.reply, first.toolCalls).text };
  // a turn its ceiling ended is a timeout whoever may decline, never an overloaded model
  if (result.terminal !== 'done' && ctx.abort.signal.reason === TURN_TIMED_OUT) {
    return await failed(ctx, result);
  }

  if (!ctx.req.mayDecline) return result;
  if (result.terminal !== 'done') return await failed(ctx, result);
  if (result.reply.trim().length === 0) {
    return { send: false, reason: 'empty-reply', ended: 'declined' };
  }
  if (!declinedTurn(result.reply)) return result;
  const tail = declinedTail(result.reply);
  if (tail) {
    logger.info(
      { ...ctx.req.log, tail },
      'conversations: the turn declined with a trailing remark',
    );
  }
  return silence(ctx, 'nothing-to-say');
}

type Retry = (instruction: string) => {
  again: RoomSendCapture | null;
  asks: AwaitReplyCapture | null;
  run: Promise<ExternalChatTurnResult>;
};

/**
 * Screen the reply, retrying where the door asks for it. `offeredTools` are the tools the turn could
 * call, which the screen holds a status claim to. `firstAsked` is whether the first attempt
 * called `await_reply`; a retry's own call replaces it, because the delivered text is the last
 * attempt's, and a code-authored line never awaits anything. `held` is whether the turn held a
 * write for the person's agreement: its reply then waits on them whatever the model declared.
 */
async function screenReply(
  ctx: TurnContext,
  result: ExternalChatTurnResult,
  firstAsked: boolean,
  held: () => boolean,
  offeredTools: readonly string[],
  retry: Retry,
): Promise<TurnReply> {
  const { req } = ctx;
  let declinedInRetry = false;
  let asked = firstAsked;
  const calls = [...result.toolCalls];
  const screened = await screenedTurnReply({
    door: req.door,
    projectId: req.venue.projectId,
    conversationId: ctx.conversationId,
    askedIn: (await answerInOf(ctx))?.language ?? null,
    question: req.message,
    toolResults: () => ctx.writes?.resultTexts() ?? [],
    namedResults: () => ctx.writes?.results() ?? [],
    first: result,
    offeredTools,
    setPhase: ctx.setPhase,
    stage: ctx.stage,
    chatRoom: req.venue.adapter !== 'web',
    ...(req.log ? { log: req.log } : {}),
    retry: async (instruction) => {
      const { again, asks, run } = retry(instruction);
      const retried = await run;
      asked = asks?.declared() ?? false;
      calls.push(...retried.toolCalls);
      const reply = again ? (again.captured() ?? '') : retried.reply;
      const text = correctFalseClaims(reply, calls).text;
      if (req.mayDecline && declinedTurn(text)) {
        declinedInRetry = true;
        return { ...retried, toolCalls: [...calls], reply: '' };
      }
      return { ...retried, toolCalls: [...calls], reply: text };
    },
  });
  if (declinedInRetry) return silence(ctx, 'nothing-to-say');
  // the agent could not speak: its turn failed, and the person is told so once in core's line
  if (!screened.said && screened.failed) return await failed(ctx, screened.failed);
  // the agent wrote nothing, or nothing it wrote passed: its own silence, which core never fills
  if (!screened.said) {
    return silence(ctx, repairIssueLinks(result.reply).trim() ? 'screen-refused' : 'empty-reply');
  }
  const message = screened.said;
  const blocks = ctx.stage.kept();
  return {
    send: true,
    message,
    screenReplaced: message.text.trim() !== repairIssueLinks(result.reply).trim(),
    awaitsReply: (asked || held()) && message.proof !== null,
    ...(blocks.length > 0 ? { blocks } : {}),
  };
}
