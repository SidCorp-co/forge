/**
 * A park at `needs_info` for a person's answer or decision that no open question carries (ISS-2283
 * c118, FB-1684): it never reads "asked in Needs you". Its newest decision naming whom it waits on,
 * by a date or a condition, makes it that person's until then; else nobody has been asked, and the
 * act left is the master's: ask, or record whom it waits on and until when. The pass brief reads the
 * same rule (`stale.ts:staleIssuesOf`, `parkUnasked`).
 */

import { type Said, say } from '@forge/contracts/said';
import { heldByDecision } from '../lib/held-by-decision.js';
import { personNamedBy } from './park-owed.js';
import { roomNameIn } from './room-name.js';
import type { IssueStandingInput, Turn } from './standing.js';
import { answerTurn } from './standing-answer.js';
import { wait } from './standing-wait.js';
import { namesWhatItWaitsOn } from './wait-words.js';

export function unaskedParkTurn(input: IssueStandingInput): Turn | null {
  if (input.status !== 'needs_info' || input.owesAnswer) return null;
  if (input.waitingKind === 'needs_resource' || input.answered) return null;
  const d = input.decision ?? null;
  const held = heldByDecision(d, input.statusSince, input.now);
  if (
    d &&
    held &&
    namesWhatItWaitsOn({ condition: null, decision: null, why: d.why }, input.writers)
  ) {
    const who =
      personNamedBy(d.why, input.writers) ??
      roomNameIn(d.why) ??
      (/\bowner\b/i.test(d.why) && input.projectOwner ? input.projectOwner : 'a person');
    return {
      group: 'paused',
      waitingOn: wait(
        'person',
        say('standing.who.named', { name: who }),
        say('standing.act.none'),
        say('issues.rule.parkHeldOnPerson', { who, until: held.until, why: held.why }),
      ),
    };
  }
  return {
    group: 'queued',
    waitingOn: wait(
      'master',
      say('standing.who.master'),
      say('issues.standing.act.askOrRecord'),
      say('issues.rule.parkUnasked'),
    ),
  };
}

/** A park at `needs_info`: an open question's answer, else the unasked turn above. */
export const needsInfoTurn = (input: IssueStandingInput, owed: Said): Turn =>
  unaskedParkTurn(input) ?? answerTurn(input, owed, say('issues.rule.needsInfo'));
