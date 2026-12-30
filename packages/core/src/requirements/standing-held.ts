/**
 * What an agreed requirement's move into delivery waits on while its own gate would refuse it
 * (ISS-1084, FB-561: agenfold REQ-18 was asked to start delivery while its check was owed). The move
 * is never asked of anyone while its refusal stands: the standing names the act that clears it, at
 * its door. Pure, like `standing.ts`, whose move turn reads it.
 */

import type { RequirementWaitingOn } from '@forge/contracts/requirements';
import { type Said, say, sayEn } from '@forge/contracts/said';
import { waitingOn } from '@forge/contracts/standing';
import { waitNamesMaster } from '../lib/master-wait.js';
import { signerWait } from './standing-gates.js';
import type { WorkTurn } from './standing-work.js';

/** What of a requirement's delivery check would refuse its move into delivery now. */
export interface DeliveryHold {
  /** Its open questions the gate refuses on (`REQUIREMENT_QUESTION_OPEN`). */
  questions: number;
  /** Whether a person, not the master, owes one of them. */
  person: boolean;
  /** The steward's check is owed and unfinished (`REQUIREMENT_UNCHECKED`). */
  unchecked: boolean;
  lastTry: DeliveryLastTry | null;
}

export interface DeliveryLastTry {
  state: 'failed' | 'skipped';
  at: string;
  why: string | null;
  retryAt: string;
}

/**
 * The turn a hold puts in place of the move: its open questions first, answered by whoever owes them
 * (the master, or a signer where a person owes one), then the steward's check. Null where nothing of
 * the check holds the move.
 */
export function heldTurn(
  hold: DeliveryHold | null | undefined,
  viewer: Parameters<typeof signerWait>[0],
): WorkTurn | null {
  if (!hold) return null;
  if (hold.questions > 0) {
    const act =
      hold.questions === 1
        ? say('standing.act.answerDeliveryQuestion')
        : say('standing.act.answerDeliveryQuestions', { n: hold.questions });
    const rule = say('requirements.rule.deliveryQuestionOpen');
    if (hold.person) return signerWait(viewer, act, rule);
    return {
      group: 'waiting',
      waitingOn: waitingOn(
        'agent',
        { who: say('standing.who.master'), act, rule },
        { dueAt: null },
      ),
    };
  }
  if (!hold.unchecked) return null;
  const tried = hold.lastTry;
  return {
    group: 'waiting',
    waitingOn: waitingOn(
      'agent',
      {
        who: say('standing.who.steward'),
        act: tried
          ? say('standing.act.retryDeliveryCheck', { at: tried.retryAt })
          : say('standing.act.finishDeliveryCheck'),
        rule: tried
          ? say('requirements.rule.deliveryCheckFailed', {
              state: tried.state,
              ended: tried.at,
              why: tried.why ?? 'none recorded',
            })
          : say('requirements.rule.deliveryUnchecked'),
      },
      { dueAt: tried?.retryAt ?? null },
    ),
  };
}

export { heldByDecision } from '../lib/held-by-decision.js';

/** The longest a condition is quoted in the act line; the rule beside it quotes it whole. */
const ACT_UNTIL_CHARS = 64;

function clipped(text: string): string {
  if (text.length <= ACT_UNTIL_CHARS) return text;
  const cut = text.slice(0, ACT_UNTIL_CHARS);
  const space = cut.lastIndexOf(' ');
  return `${(space > ACT_UNTIL_CHARS / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/u, '')}…`;
}

/**
 * The act a held wait names (ISS-2096 c34, roto REQ-158): the decision and when it lapses lead, and
 * nothing in it says the act is owed now or overdue. A master's act is said after the hold, a breakdown
 * without its "now" and date; the BA's check keeps its own key, which Needs you opens it by, the hold
 * in place of its date.
 */
function heldAct(w: RequirementWaitingOn, until: string): Said | null {
  const act = w.says.act;
  if (act.key === 'standing.act.check') {
    return say('standing.act.check', {
      criteria: String(act.vars?.criteria ?? ''),
      when: say('standing.heldByDecision', { until }),
    });
  }
  if (!waitNamesMaster(w)) return null;
  const then = act.key === 'standing.act.breakDownBy' ? say('standing.act.breakDown') : act;
  return say('standing.act.heldByDecision', { until: clipped(until), act: then });
}

/** The rule under a hold, without the words that say the act is owed now or overdue. */
function untimedRule(rule: Said): Said {
  if (rule.key === 'requirements.rule.breakdownDue') return say('requirements.rule.noIssue');
  if (rule.key === 'requirements.rule.check' && rule.vars?.overdue) {
    return say('requirements.rule.check', {
      r: Number(rule.vars.r),
      date: String(rule.vars.date),
      days: Number(rule.vars.days),
      overdue: null,
    });
  }
  return rule;
}

/**
 * The wait a decision holds: its act leads with the decision and when it lapses, its rule names the
 * decision, and it carries no due date while the hold stands. Once the decision lapses the wait is
 * read without it, overdue again where its date passed (`heldByDecision` answers null).
 */
export function heldWait(
  w: RequirementWaitingOn,
  held: { why: string; until: string },
): RequirementWaitingOn {
  const rule = say('requirements.rule.heldByDecision', {
    rule: untimedRule(w.says.rule),
    until: held.until,
    why: held.why,
  });
  const act = heldAct(w, held.until) ?? w.says.act;
  return {
    ...w,
    act: sayEn(act),
    rule: sayEn(rule),
    dueAt: null,
    says: { ...w.says, act, rule },
  };
}
