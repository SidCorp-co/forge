// The reply rules and the case counts, run DAILY per room on real replies (ISS-1540, REQ-117 BC-3). The
// same computational rules the release replay counts (`reply-metrics.ts:barBreaches`, ISS-1534: one post
// per matter per person turn, no internal text, no escalation, at most three decisions each with a
// recommendation, no burst) are counted over the last day, beside two counts read from the case record
// (`cases/question-counts.ts`): questions per case and questions whose answer was already readable. No
// message is read for these: the reply rows give counts and the case counts name no body; a reply's
// length is a diagnostic on the read and never a rule. A breach names the room and the rule and goes by
// one ladder: the FIRST breach of a room and rule is recorded and shown (`observed`, a warning in the
// log and a row); a REPEAT inside fourteen days sends the issues that own the room agent's work back to
// `reopen` through the path the release replay uses (`reply-replay-ports.ts`). The semantic judge's
// readings (`semantic-judge-store.ts`) join the same ladder as `semantic_<test>` findings, with one
// difference: while the owner has not accepted a calibration a repeat is only `warned`, never a reopen. One row per project, room, rule and
// day (`support_reply_bar_days`), so a rerun of a day writes and reopens nothing. Run by the daily
// `support-replay-export` timer (`reply-replay-release.ts:replayExport`), no scheduler of its own.

import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
import {
  type CaseQuestionFacts,
  projectsWithCases,
  readCaseQuestionFacts,
} from '../cases/index.js';
import { db } from '../db/client.js';
import { issues } from '../db/schema.js';
import { supportRooms } from '../db/schema-support.js';
import {
  type REPLY_BAR_STAGES,
  supportReplayChecks,
  supportReplyBarDays,
} from '../db/schema-support-replay.js';
import { projectsHoldingRules, readRuleLedgerCheck } from '../knowledge/index.js';
import { logger } from '../lib/logger.js';
import {
  BLOCKED_READ_RULE,
  type BlockedReadTurn,
  blockedReadFindings,
  HANDED_CLAIM_RULE,
  HIDDEN_VALUE_RULE,
  handedClaimFindings,
  hiddenValueFindings,
  readBlockedReadTurns,
  STEPS_UNVERIFIED_RULE,
  stepsUnverifiedFindings,
} from './blocked-read-replies.js';
import {
  handIdeasOwed,
  IDEA_LOOKBACK_DAYS,
  type IDEA_RULE,
  ideaFindings,
  readUnlinkedIdeas,
  type UnlinkedIdea,
  workingDayCutoff,
} from './owner-ideas.js';
import { type ProductDebt, productDebtBreach } from './product-debt.js';
import { readProductDebt } from './product-debt-read.js';
import {
  handQuotesOwed,
  type QUOTE_RULE,
  type QuotedRecord,
  quoteFinding,
  readQuotedRecords,
} from './record-bars.js';
import {
  type BarBreach,
  barBreaches,
  type RoomReplyMetrics,
  readRoomReplyMetrics,
} from './reply-metrics.js';
import { roomAgentTouched } from './reply-release-check.js';
import { supportReplay } from './reply-replay-ports.js';
import { RULE_CARD_RULE, ruleCardFindings } from './rule-findings.js';
import {
  isSemanticRule,
  type SemanticBreach,
  type SemanticRule,
  semanticBreaches,
} from './semantic-findings.js';
import { judgeMayReopen, judgeWindow, readVerdicts } from './semantic-judge-store.js';

/** The case counts' bars, ours: a case asks at most this many questions a day, and none was readable. */
export const CASE_BARS = { questionsPerCase: 3 } as const;
/** A repeat is a breach of the same room and rule within this many days before. */
const REPEAT_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The room the case record's rules are named under: cases belong to a project, not a chat room. */
export const CASES_ROOM = 'cases';

export type DailyRule =
  | BarBreach['rule']
  | 'questions_per_case'
  | 'readable_question'
  | 'product_debt'
  | typeof QUOTE_RULE
  | typeof IDEA_RULE
  | typeof RULE_CARD_RULE
  | typeof BLOCKED_READ_RULE
  | typeof HANDED_CLAIM_RULE
  | typeof HIDDEN_VALUE_RULE
  | typeof STEPS_UNVERIFIED_RULE
  | SemanticRule;
type Stage = (typeof REPLY_BAR_STAGES)[number];
/**
 * The rules that observe and warn and never send an issue back, a repeat included (ISS-1541): product
 * debt is owed work the room agent is handed (ISS-1544), not a reply rule.
 */
const OBSERVE_ONLY: ReadonlySet<DailyRule> = new Set<DailyRule>([
  'quoted_utterance',
  'owner_idea_unlinked',
  'product_debt',
  RULE_CARD_RULE,
]);
/**
 * The rules that observe the first time and warn on a repeat (REQ-117: observe, warn, reopen), and
 * reopen nothing until their owner's rule says when (ISS-1561: a "cannot" after a blocked read).
 */
const WARN_ON_REPEAT: ReadonlySet<DailyRule> = new Set<DailyRule>([
  BLOCKED_READ_RULE,
  HANDED_CLAIM_RULE,
  HIDDEN_VALUE_RULE,
  STEPS_UNVERIFIED_RULE,
]);
export interface DailyBreach {
  room: string;
  rule: DailyRule;
  detail: string;
}

/** The case counts' breaches: a case over the question bar, and any question already readable. */
export function caseBreaches(facts: CaseQuestionFacts): DailyBreach[] {
  const out: DailyBreach[] = [];
  const over = facts.perCase.filter((c) => c.questions > CASE_BARS.questionsPerCase);
  if (over.length > 0) {
    out.push({
      room: CASES_ROOM,
      rule: 'questions_per_case',
      detail: `${over.length} case(s) asked more than ${CASE_BARS.questionsPerCase} questions in a day (most: ${Math.max(...over.map((c) => c.questions))}), the bar is ${CASE_BARS.questionsPerCase}`,
    });
  }
  if (facts.readable > 0) {
    out.push({
      room: CASES_ROOM,
      rule: 'readable_question',
      detail: `${facts.readable} of ${facts.questions} questions asked an answer already readable in the case or the project's knowledge, the bar is none`,
    });
  }
  return out;
}

export interface BarDayStore {
  /** Whether the day already holds a row for the room and rule. */
  exists(p: { projectId: string; room: string; rule: string; day: string }): Promise<boolean>;
  /** Whether the room and rule broke the bar on an earlier day within `REPEAT_DAYS`. */
  brokeBefore(p: { projectId: string; room: string; rule: string; day: string }): Promise<boolean>;
  save(p: {
    projectId: string;
    room: string;
    rule: string;
    day: string;
    detail: string;
    stage: Stage;
    reopened: string[];
  }): Promise<void>;
}

export interface DailyBarsDeps {
  now?: () => Date;
  projects?: (since: Date, until: Date) => Promise<string[]>;
  rooms?: (projectId: string, since: Date, until: Date) => Promise<RoomReplyMetrics[]>;
  cases?: (projectId: string, since: Date, until: Date) => Promise<CaseQuestionFacts>;
  /** The record writes of the day carrying a long quote (`record-bars.ts`). */
  records?: (projectId: string, since: Date, until: Date) => Promise<QuotedRecord[]>;
  /** The owner messages a working day old with no record (`owner-ideas.ts`). */
  ideas?: (projectId: string, from: Date, before: Date) => Promise<UnlinkedIdea[]>;
  /** Hands the Audit each quoted record's owed rewrite as an open debt (`record-bars.ts`). */
  handQuotes?: (projectId: string, records: readonly QuotedRecord[]) => Promise<number>;
  /** Hands the agent each owed idea in its thread. */
  handIdeas?: (ideas: readonly UnlinkedIdea[]) => Promise<number>;
  /** The replies of the day with their turn's tools (ISS-1561): a "cannot" with no ask of the master, observed. */
  blocked?: (projectId: string, since: Date, until: Date) => Promise<BlockedReadTurn[]>;
  store?: BarDayStore;
  /** The project's rules with no spec card (ISS-1539): one finding each, observed, never a refusal. */
  ruleCheck?: typeof readRuleLedgerCheck;
  /** The projects the rule check visits: those holding a rule, whether or not they hold a user room. A `projects` list handed in stands for them. */
  ruleProjects?: () => Promise<string[]>;
  /** The project's product debt (ISS-1544): recorded each day it is above zero, never a reopen. */
  debt?: (projectId: string) => Promise<ProductDebt>;
  /**
   * The semantic judge's findings for the window: it reads the replies not yet read, keeps the readings,
   * and returns the rooms and tests the window's readings fail, with how many replies it could not read.
   */
  judge?: (
    projectId: string,
    since: Date,
    until: Date,
  ) => Promise<{ breaches: SemanticBreach[]; unjudged: number }>;
  /** Whether the owner has accepted the judge's calibration: only then may its repeat reopen. */
  mayReopen?: (projectId: string) => Promise<boolean>;
  /** The issues that own the room agent's work in this project: what a repeat sends back. */
  owners?: (projectId: string) => Promise<string[]>;
  reopen?: (input: { issueId: string; what: string }) => Promise<'reopened' | 'stays' | 'unknown'>;
}

export interface DailyBarsOutcome {
  day: string;
  breaches: {
    projectId: string;
    room: string;
    rule: DailyRule;
    stage: Stage;
    reopened: string[];
  }[];
  /** Rooms and rules already recorded for the day: nothing was done for them. */
  skipped: number;
  /** Replies the semantic judge could not read today (said in the log, never counted as a pass). */
  unjudged: number;
}

/** The default judge step: read what is unread, then the window's readings, as findings. */
async function judgeDay(projectId: string, since: Date, until: Date) {
  const run = await judgeWindow(projectId, since, until);
  if (run.unjudged.length > 0) {
    logger.error(
      { projectId, unjudged: run.unjudged },
      'support: the semantic judge could not read some replies',
    );
  }
  return {
    breaches: semanticBreaches(await readVerdicts(projectId, since, until)),
    unjudged: run.unjudged.length,
  };
}

export const dbBarDayStore: BarDayStore = {
  async exists(p) {
    const [r] = await db
      .select({ id: supportReplyBarDays.id })
      .from(supportReplyBarDays)
      .where(
        and(
          eq(supportReplyBarDays.projectId, p.projectId),
          eq(supportReplyBarDays.room, p.room),
          eq(supportReplyBarDays.rule, p.rule),
          eq(supportReplyBarDays.day, p.day),
        ),
      )
      .limit(1);
    return Boolean(r);
  },
  async brokeBefore(p) {
    const [r] = await db
      .select({ id: supportReplyBarDays.id })
      .from(supportReplyBarDays)
      .where(
        and(
          eq(supportReplyBarDays.projectId, p.projectId),
          eq(supportReplyBarDays.room, p.room),
          eq(supportReplyBarDays.rule, p.rule),
          lt(supportReplyBarDays.day, p.day),
          gte(supportReplyBarDays.day, sql`(${p.day}::date - ${REPEAT_DAYS}::int)`),
        ),
      )
      .limit(1);
    return Boolean(r);
  },
  async save(p) {
    await db.insert(supportReplyBarDays).values(p).onConflictDoNothing();
  },
};

/** The projects with a user room or a case message in the window. */
async function projectsOf(since: Date, until: Date): Promise<string[]> {
  const rooms = await db
    .selectDistinct({ projectId: supportRooms.projectId })
    .from(supportRooms)
    .where(sql`${supportRooms.kind} in ('support', 'agent')`);
  return [
    ...new Set([...rooms.map((r) => r.projectId), ...(await projectsWithCases(since, until))]),
  ];
}

/** The issues the project's latest release that touched a room agent file carried, by those files. */
async function ownersOf(projectId: string): Promise<string[]> {
  const [check] = await db
    .select({ runId: supportReplayChecks.runId })
    .from(supportReplayChecks)
    .where(
      and(
        eq(supportReplayChecks.projectId, projectId),
        sql`cardinality(${supportReplayChecks.touched}) > 0`,
      ),
    )
    .orderBy(desc(supportReplayChecks.checkedAt))
    .limit(1);
  if (!check) return [];
  const rows = await db
    .select({ id: issues.id, paths: issues.mergedPaths })
    .from(issues)
    .where(eq(issues.releaseBatchRunId, check.runId));
  return rows
    .filter((r) => roomAgentTouched(r.paths?.changes.map((c) => c.path) ?? []).length > 0)
    .map((r) => r.id);
}

/**
 * One day's run. Per project: each user room's bars and the case counts over the day before `now`;
 * each breach not yet kept for today is recorded, and a repeat reopens the owners first. A project that
 * cannot be read is logged and the run goes on; the error is thrown after the last project, so the timer
 * shows it failed.
 */
export async function runDailyBars(deps: DailyBarsDeps = {}): Promise<DailyBarsOutcome> {
  const until = (deps.now ?? (() => new Date()))();
  const since = new Date(until.getTime() - DAY_MS);
  const day = until.toISOString().slice(0, 10);
  const store = deps.store ?? dbBarDayStore;
  const out: DailyBarsOutcome = { day, breaches: [], skipped: 0, unjudged: 0 };
  let failure: unknown = null;
  for (const projectId of await (deps.projects ?? projectsOf)(since, until)) {
    try {
      const rooms = await (deps.rooms ?? ((p, s, u) => readRoomReplyMetrics(s, u, p)))(
        projectId,
        since,
        until,
      );
      const facts = await (deps.cases ?? readCaseQuestionFacts)(projectId, since, until);
      const debt = productDebtBreach(await (deps.debt ?? readProductDebt)(projectId));
      const quotedRecords = await (deps.records ?? readQuotedRecords)(projectId, since, until);
      const quoted = quoteFinding(quotedRecords);
      const ideas = await (deps.ideas ?? readUnlinkedIdeas)(
        projectId,
        new Date(until.getTime() - IDEA_LOOKBACK_DAYS * DAY_MS),
        workingDayCutoff(until),
      );
      const semantic = await (deps.judge ?? judgeDay)(projectId, since, until);
      out.unjudged += semantic.unjudged;
      const found: DailyBreach[] = [
        ...barBreaches(rooms),
        ...semantic.breaches,
        ...caseBreaches(facts),
        ...(debt ? [debt] : []),
        ...(quoted ? [quoted] : []),
        ...ideaFindings(ideas),
        ...(await roomTurnFindings(projectId)),
      ];
      // a hand-on that fails is logged and the day's count goes on: the finding is kept either way
      if (quotedRecords.length > 0) {
        await (deps.handQuotes ?? handQuotesOwed)(projectId, quotedRecords).catch((err) =>
          logger.error({ err, projectId }, 'support: an owed quoted record was not handed on'),
        );
      }
      if (ideas.length > 0) {
        await (deps.handIdeas ?? handIdeasOwed)(ideas).catch((err) =>
          logger.error({ err, projectId }, 'support: an owed owner idea was not handed on'),
        );
      }
      await keep(projectId, found);
    } catch (err) {
      failure = err;
      logger.error({ err, projectId }, 'support: the daily reply rules could not be counted');
    }
  }
  // The rule ledger is its own pass: the projects holding rules, not the ones with a user room (ISS-1539).
  const { projects } = deps;
  const ruleProjects =
    deps.ruleProjects ?? (projects ? () => projects(since, until) : projectsHoldingRules);
  for (const projectId of await ruleProjects()) {
    try {
      await keep(
        projectId,
        ruleCardFindings(await (deps.ruleCheck ?? readRuleLedgerCheck)(projectId)),
      );
    } catch (err) {
      failure = err;
      logger.error({ err, projectId }, 'support: the daily rule check could not be counted');
    }
  }
  if (failure) throw failure;
  return out;

  /** Records each finding not yet kept for today; a repeat of a reply bar reopens the owners first. */
  async function roomTurnFindings(projectId: string): Promise<DailyBreach[]> {
    const turns = await (deps.blocked ?? readBlockedReadTurns)(projectId, since, until);
    return [
      ...blockedReadFindings(turns),
      ...handedClaimFindings(turns),
      ...hiddenValueFindings(turns),
      ...stepsUnverifiedFindings(turns),
    ] as DailyBreach[];
  }

  async function keep(projectId: string, found: DailyBreach[]): Promise<void> {
    for (const b of found) {
      const key = { projectId, room: b.room, rule: b.rule, day };
      if (await store.exists(key)) {
        out.skipped += 1;
        continue;
      }
      const repeat =
        (!OBSERVE_ONLY.has(b.rule) || WARN_ON_REPEAT.has(b.rule)) && (await store.brokeBefore(key));
      // a judge's repeat reopens only once the owner accepted its calibration; until then it warns
      const calibrated =
        !isSemanticRule(b.rule) || (await (deps.mayReopen ?? judgeMayReopen)(projectId));
      const stage: Stage = !repeat
        ? 'observed'
        : calibrated && !WARN_ON_REPEAT.has(b.rule)
          ? 'reopened'
          : 'warned';
      const reopened: string[] = [];
      if (stage === 'reopened') {
        const reopen = deps.reopen ?? supportReplay().reopenOnCheckFail;
        const what = `the room ${b.room} broke the reply rule ${b.rule} again in the daily count (${b.detail})`;
        for (const issueId of await (deps.owners ?? ownersOf)(projectId)) {
          if ((await reopen({ issueId, what })) === 'reopened') reopened.push(issueId);
        }
      }
      await store.save({
        ...key,
        detail: b.detail,
        stage,
        reopened,
      });
      logger.warn(
        {
          projectId,
          room: b.room,
          rule: b.rule,
          stage,
          reopened,
        },
        `support: room ${b.room} breaks the reply rule ${b.rule}: ${b.detail}`,
      );
      out.breaches.push({
        projectId,
        room: b.room,
        rule: b.rule,
        stage,
        reopened,
      });
    }
  }
}
