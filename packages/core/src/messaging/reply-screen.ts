import type { Tx } from '../db/client.js';
import type { DoorId, MessageVerdict } from './contract.js';
import { doorCell } from './doors.js';
import type { ProgressFacts, ToolResultEntry } from './facts.js';
import { groundingReads } from './figure-sources.js';
import { gatherFacts } from './gather.js';
import { withGrounding } from './grounding-rule.js';
import { countsRead, figuresIn } from './progress-rule.js';
import type { AgreedRecord } from './reads.js';
import { screenMessage } from './screen.js';
import { memoryDatesRead } from './status-claims-rule.js';

interface ReplyScreenInput {
  readonly projectId: string;
  /** The message as its reader will see it; more than one where it renders as parts. */
  readonly segments: readonly string[];
  readonly toolCalls: readonly {
    name: string;
    arguments: string;
    isError?: boolean;
  }[];
  /** The tools the writer's turn was offered; a rule holding a claim to a read judges only where one was. */
  readonly offeredTools?: readonly string[];
  /**
   * The snapshot the writer's own turn was shown.
   */
  readonly progress: ProgressFacts | null;
  readonly noticeLines?: readonly string[];
  /** A caller inside a transaction MUST pass its own handle. */
  readonly executor?: Tx;
  /** Records agreed outside a conversation that ground a claim: a support thread's agreed filings (ISS-1235). */
  readonly agreedRecords?: readonly AgreedRecord[];
  /**
   * What the writer's own turn read, where the caller has it: a date or status the reply states
   * about the tracker is then held to these (`grounding-rule.ts`), and the run ids they name are the
   * runs a figure is held to. An Agent session's are its shell's results, its report runs among them.
   */
  readonly toolResults?: readonly string[];
  /**
   * What the person asked. Given, a figure the reply states is held to the turn's report runs and
   * declared reads (`figures-rule.ts`), whatever tools the turn was offered: a door with no report
   * tool still holds a figure to what it read (REQ-32 BC-6). A number the person typed may only be
   * said back as theirs.
   */
  readonly question?: string;
  /**
   * The blocks held with this reply, posted with it if it passes. Given, a block's title and labels
   * are read from them rather than from the turn's calls, which name blocks that were refused or
   * belong to an answer this reply replaced.
   */
  readonly heldBlocks?: readonly unknown[];
  /**
   * What each of the turn's calls returned, by the tool's name. Given, the results of the reads
   * `figure-sources.ts:FIGURE_READS` declares ground a figure as a report run does, and are the
   * reads a figure names as its source.
   */
  readonly namedResults?: readonly ToolResultEntry[];
  /** The conversation the reply is posted in: a record agreed in it grounds a claim to it. */
  readonly conversationId?: string;
}

/**
 * What the figures rule reads of this turn, or nothing where the caller gave no question. Whether the
 * turn could run a report does not decide it: the BA door offers none, and judged nothing there, so
 * the asker's own figure went out as the project's (QA of ISS-446 on 0.4.0-dev.202).
 */
function figureInput(
  input: ReplyScreenInput,
  held: readonly string[],
): { asked: string; texts: readonly string[]; reads: readonly ToolResultEntry[] } | undefined {
  if (input.question === undefined) return undefined;
  const sent = [
    ...input.toolCalls.filter((c) => c.isError !== true).map((c) => c.arguments),
    ...held,
  ];
  const results = input.toolResults ?? [];
  const reads = groundingReads(input.namedResults ?? []);
  return { asked: input.question, texts: [...results, ...sent], reads };
}

export async function screenReplyAtDoor(
  door: DoorId,
  input: ReplyScreenInput,
): Promise<MessageVerdict> {
  const { audience, intent } = doorCell(door);
  const held = input.heldBlocks?.map((b) => JSON.stringify(b));
  const figures = figureInput(input, held ?? []);
  const facts = await gatherFacts({
    projectId: input.projectId,
    audience,
    intent,
    segments: input.segments,
    toolCalls: input.toolCalls,
    ...(input.offeredTools ? { offeredTools: input.offeredTools } : {}),
    ...(input.toolResults
      ? {
          readCounts: countsRead(input.toolResults),
          memoryDates: memoryDatesRead(input.toolResults),
        }
      : {}),
    progress: input.progress,
    ...(input.noticeLines ? { noticeFigures: figuresIn(input.noticeLines) } : {}),
    ...(input.question !== undefined ? { question: input.question } : {}),
    ...(figures ? { figures } : {}),
    ...(held ? { heldBlocks: held } : {}),
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    ...(input.agreedRecords ? { agreedRecords: input.agreedRecords } : {}),
    ...(input.executor ? { executor: input.executor } : {}),
  });
  const verdict = screenMessage({ audience, intent, segments: input.segments, facts });
  return input.toolResults
    ? withGrounding(verdict, input.segments, input.toolResults, facts)
    : verdict;
}
