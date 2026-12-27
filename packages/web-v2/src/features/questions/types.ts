import type { QuestionSuggestion } from "@forge/contracts/question-suggestion";
import type {
  AnswerHold,
  AnswerResume,
  QuestionAsker,
  QuestionRoundFacts,
  QuestionSubject,
} from "@forge/contracts/questions";


export type OptionAuthority = "writer" | "admin";
export type OptionBinding = "this_call" | "session" | "project";
export type OptionExecutor = "agent" | "core" | "human";

type QuestionStatus = "open" | "answered" | "void" | "expired" | "needs_info";
type BlockerKind = "machine" | "master_or_peer" | "human";

export interface QuestionOption {
  id: string;
  label: string;
  authority: OptionAuthority;
  bindsTo: OptionBinding;
  executedBy: OptionExecutor;
  fingerprint?: string;
  /** Choosing it carries the person's words too ("Decide per criterion, named in the answer", ISS-826). */
  takesText?: boolean;
}

export interface VisibleOption extends QuestionOption {
  locked: boolean;
}

type AnswerShape = "choice" | "free_text";

interface StepCommon {
  round: number;
  prompt: string;
  askedAt: string;
  answeredAt?: string;
  answeredBy?: string;
  /** The recorded decision of a person that an agent's answer carried, not a new one (ISS-1985). */
  source?: { key: string; value: string; by: string };
  /** What the answer said the issue still waits on. */
  hold?: AnswerHold;
  /** What the answer did to the issue it stopped, once core recorded it. */
  resume?: AnswerResume;
}

interface ChoiceStep extends StepCommon {
  answerShape: "choice";
  options: QuestionOption[];
  recommendedOptionId: string;
  chosenOptionId?: string;
  /** The words a `takesText` option was answered with (ISS-826). */
  chosenText?: string;
  answerText?: string;
}

interface FreeTextStep extends StepCommon {
  answerShape: "free_text";
  needed: string;
  /** The answer the asker recommends, which a person may send as it stands. */
  recommended?: string;
  answerText?: string;
}

export type QuestionStep = ChoiceStep | FreeTextStep;

export function isChoiceStep(step: QuestionStep): step is ChoiceStep {
  if (step.answerShape === "choice") return true;
  const untagged = step as { answerShape?: AnswerShape; options?: unknown };
  return untagged.answerShape === undefined && Array.isArray(untagged.options);
}

/** A question as every reader answers it: the open round's facts (`QuestionRoundFacts`) and its rounds. */
export interface AgentQuestion extends QuestionRoundFacts {
  id: string;
  projectId: string;
  issueId: string | null;
  status: QuestionStatus;
  blockerKind: BlockerKind;
  /** Every round, on the issue and single-question reads; the project page reads only `currentStep`. */
  steps?: QuestionStep[];
  /** The last round, on the project page read only; `currentRoundOf` reads either shape. */
  currentStep?: QuestionStep | null;
  rounds?: number;
  maxRounds: number;
  voidReason: string | null;
  endedReason: string | null;
  parkDeadlineAt: string | null;
  createdAt: string;
  updatedAt: string;
  options: VisibleOption[];
  /** The assistant's record for a round (REQ-41 BC-2): the suggested answer, or why it drafted none. */
  suggestion?: QuestionSuggestion | null;
  origin?: { kind: string; documentId?: string; number?: string } | null;
  /** The issue whose merge mark answers this question, by its key; recording the mark answers it. */
  awaitsMerge?: { issueId: string; key: string } | null;
  /** Who asked it through their own door; null where the system asked or the row predates 0512. */
  asker?: QuestionAsker | null;
  /** What it is about, as core names it (ISS-583); null where it names nothing. */
  subject?: QuestionSubject | null;
}

export interface QuestionListResponse {
  questions: AgentQuestion[];
  total?: number;
  hasMore?: boolean;
  nextCursor?: string | null;
}

export function currentRoundOf(question: AgentQuestion): QuestionStep | undefined {
  return question.steps?.[question.steps.length - 1] ?? question.currentStep ?? undefined;
}

export function earlierRoundsOf(question: AgentQuestion): QuestionStep[] {
  return question.steps ? question.steps.slice(0, -1) : [];
}

export function roundCountOf(question: AgentQuestion): number {
  return question.steps?.length ?? question.rounds ?? (question.currentStep ? 1 : 0);
}

/** An option, with its words where it takes them (`takesText`); or a free answer. */
export type GivenAnswer = { optionId: string; text?: string } | { text: string; optionId?: never };

/** The answer does not release its issue: what it still waits on, and the issue key that blocks it. */
interface StillWaits {
  reason: string;
  blockedBy?: string;
}

export type AnswerInput = GivenAnswer & {
  questionId: string;
  round: number;
  note?: string;
  stillWaits?: StillWaits;
};
