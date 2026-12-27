// The verdict on one reply a room agent audited (ISS-1250): its own reading against the one rubric
// (`@forge/contracts/support-reply-audit`), with each line code can tell checked beside it
// (`code-lines.ts`: grant talk, a direction to a screen, an API-host link). No code tells a reply's
// language (ISS-1451); the semantic judge reads it against the message answered. Code adds what the
// agent missed so the record is true; it decides nothing about the reply, which was already posted.

import type { SupportRoomKind } from '@forge/contracts/support-operations';
import type {
  ReplyFinding,
  ReplyRubricLine,
  ReplyUnchecked,
  ReplyVerdict,
  SupportAuditRequest,
} from '@forge/contracts/support-reply-audit';
import { doubledMentionIn } from '../../messaging/mention-text.js';
import { LIVE_CLAIM_RE } from '../live-claims.js';
import {
  actClaimIn,
  apiHostLinkIn,
  assertedStateClaimIn,
  behaviourClaimIn,
  grantTalkIn,
  screenClaimIn,
  servedClaimIn,
  uiDirectionIn,
  workaroundIn,
} from './code-lines.js';
import { longReplyIn, reversibleMenuIn } from './hard-shape.js';

/**
 * The reads of live state around a reply (ISS-1354): whether its own turn made one, and when the
 * session last made one in an earlier turn (null where none). A declared read, a run, a release or
 * deployment read and a look at a screen each count; `looked` is whether its turn looked at a screen
 * (ISS-1356), and `handedOn` whether an act landed somewhere else: a raise, a route, an ask or a
 * filing (ISS-1416, `dated-reads.ts:handedOn`), in its turn or earlier in its thread (ISS-1423).
 * `masterAnswered` is whether a master's facts were handed in its turn
 * (`master-tell.ts:masterToldNote`): a fresh check of what it reports, which the agent holds as the
 * case's own fact (ISS-1430, ISS-1483).
 */
export interface TurnReads {
  thisTurn: boolean;
  earlierAt: Date | null;
  looked: boolean;
  handedOn: boolean;
  masterAnswered?: boolean;
  /**
   * The agent already replied to the member's last message and posts again on it (ISS-1523 after a
   * master's answer, ISS-1713: after any further answer or message reached the thread).
   */
  answeredBefore?: boolean;
  /**
   * What the semantic judge read of this follow-up against the agent's earlier replies in the thread
   * (ISS-1819): news, a repeat, or unread. Code names a second answer only on a reading of a repeat.
   */
  followUp?: 'news' | 'repeat' | 'unread';
  /**
   * What the semantic judge read of the reply's own wording (ISS-1815): 'fact' where it states as
   * confirmed what its words show was inferred (an approximate count, a cause from timing, a sample
   * for the whole set), 'marked' where it words the inference as one, or 'unread' (no finding is made
   * from an unread: it is advice to the reply, not a gate, so a reply is never held unchecked for it).
   */
  inference?: 'fact' | 'marked' | 'unread';
  /**
   * The message the reply answers and the semantic judge's reading of the rubric's language line
   * against it (ISS-1443); 'unread' makes no finding, as with `inference`.
   */
  language?: { answered: string; read: 'kept' | 'broken' | 'unread' };
  /**
   * Whether its turn read what a deployment serves (a release or deployment read, or a note core
   * handed in after reading one), and whether it read the product itself (a look, a read or a run)
   * (ISS-1440). Unset, the turn's own read stands for both, as before.
   */
  servedRead?: boolean;
  behaviourRead?: boolean;
}

export interface AuditedReply {
  /** The reply as posted. */
  text: string;
  roomKind: SupportRoomKind;
  /** The API's public hosts no person-facing link may point at (`code-lines.ts:apiHosts`). */
  apiHosts: readonly string[];
  /** The reads around the reply, where its turn is on the record; absent, none is judged. */
  reads?: TurnReads | undefined;
}

export interface Judgement {
  /** Checks that could not run; named on the audit so a pass never reads as having made them. */
  unchecked: ReplyUnchecked[];
  verdict: ReplyVerdict;
  failed: ReplyRubricLine[];
  findings: ReplyFinding[];
}

/** The rubric lines code tells on its own, each with the words that failed it. */
export function codeFindings(reply: AuditedReply): ReplyFinding[] {
  const found: ReplyFinding[] = [];
  const grant = grantTalkIn(reply.text);
  if (grant) found.push({ line: 'no_grant_talk', why: `it says "${grant}"`, by: 'code' });
  const direction = uiDirectionIn(reply.text, reply.roomKind === 'operations');
  if (direction) {
    found.push({ line: 'no_ui_directions', why: `it says "${direction}"`, by: 'code' });
  }
  const link = apiHostLinkIn(reply.text, reply.apiHosts);
  if (link) found.push({ line: 'web_links', why: `${link} is on the API host`, by: 'code' });
  const stale = staleStateClaim(reply);
  if (stale) found.push({ line: 'accurate', why: stale, by: 'code' });
  const unseen = unseenScreenClaim(reply);
  if (unseen) found.push({ line: 'accurate', why: unseen, by: 'code' });
  const done = changeDoneClaim(reply);
  if (done) found.push({ line: 'accurate', why: done, by: 'code' });
  const unlanded = unlandedActClaim(reply);
  if (unlanded) found.push({ line: 'accurate', why: unlanded, by: 'code' });
  if (reply.reads?.answeredBefore && reply.reads.followUp === 'repeat') {
    found.push({
      line: 'one_voice',
      why: 'it posts again on a message it already answered in this thread, after a further answer or message reached the thread: say only what that changes, in one short follow-up, or stay silent; never the earlier answer again or a contradiction of it',
      by: 'code',
    });
  }
  if (reply.reads?.inference === 'fact') {
    found.push({
      line: 'accurate',
      why: 'it states an inference as confirmed fact (an approximate count, a cause read from timing, or a sample taken for the whole set): word what it verified as verified and the rest as inferred, with what would confirm it',
      by: 'code',
    });
  }
  if (reply.reads?.language?.read === 'broken') {
    found.push({
      line: 'language',
      why: `it is not in the language of the message it answers ("${reply.reads.language.answered.slice(0, 120)}"); the room's usual language is no ground`,
      by: 'code',
    });
  }
  const doubled = doubledMentionIn(reply.text);
  if (doubled) {
    found.push({
      line: 'one_mention',
      why: `it mentions @${doubled} more than once: one mention per person per post, whichever side adds it`,
      by: 'code',
    });
  }
  if (reply.roomKind === 'operations') {
    const long = longReplyIn(reply.text);
    if (long) found.push({ line: 'short', why: long, by: 'code' });
    const menu = reversibleMenuIn(reply.text);
    if (menu) {
      found.push({
        line: 'decides_reversible',
        why: `it puts ${menu} to the owner: take the recommended choice, which can be undone, and report it with how to undo it; an option list is for an irreversible act or one with no recommendation`,
        by: 'code',
      });
    }
  }
  const workaround = workaroundIn(reply.text);
  if (workaround) {
    found.push({
      line: 'no_ui_directions',
      why: `it sends a workaround step ("${workaround}"): a screen that needs one is recorded as a UI defect`,
      by: 'code',
    });
  }
  return found;
}

const RECORD_HINT = /\b(?:issues?|tickets?|release|ISS-\d+|v?\d+\.\d+\.\d+)\b|phát\s+hành/iu; // i18n-allow: the Vietnamese noun of a release
const RECORD_READ =
  ": a Forge issue's or release's status needs a read of it now (support.issues or support.releases)";
const STATE_READ =
  ': read it again in this turn (support.read) before stating it, or say plainly it is not checked now';

/** What the turn read of the one thing a claim is about; a reply with no turn on the record is not judged. */
const readOf = (reads: TurnReads, kind: 'served' | 'behaviour'): boolean =>
  (kind === 'served' ? reads.servedRead : reads.behaviourRead) ?? reads.thisTurn;

const SERVED_READ =
  ': what a deployment serves is read in this turn with support.releases or support.deployment and told as live, not live yet or when, or said plainly not confirmed now';
const BEHAVIOUR_READ =
  ': how the product behaves is read in this turn (support.look, support.read or a run), or said plainly not confirmed now';

/**
 * Why a reply's statement of a live setting, account, release, served version or product behaviour
 * rests on no read of this turn (ISS-1354, ISS-1440): one made in an earlier turn, or none, whether or
 * not the reply dates it. A state the reply says plainly it has not checked now is no statement of it.
 * A master's answer handed in the turn is a fresh check the case holds, so it covers a claim whether
 * or not the reply says whose it was: the audit once covered it only where the reply named the master
 * (ISS-1430), which taught the agent to tell users "the AdminHub side read" (ISS-1483). Null where it
 * states none.
 */
function staleStateClaim(reply: AuditedReply): string | null {
  const reads = reply.reads;
  if (!reads) return null;
  const handedCheck = Boolean(reads.masterAnswered);
  const why = (claim: string, read: string) =>
    reads.earlierAt
      ? `it states "${claim}" from a read made in an earlier turn (${reads.earlierAt.toISOString()}), not one made in this turn${read}`
      : `it states "${claim}" with no read of it made in this turn${read}`;
  if (!reads.thisTurn && !handedCheck) {
    const claim = assertedStateClaimIn(reply.text, [LIVE_CLAIM_RE]);
    if (claim) return why(claim, RECORD_HINT.test(claim) ? RECORD_READ : STATE_READ);
  }
  if (!readOf(reads, 'served') && !handedCheck) {
    const claim = servedClaimIn(reply.text, [LIVE_CLAIM_RE]);
    if (claim) return why(claim, SERVED_READ);
  }
  if (!readOf(reads, 'behaviour') && !handedCheck) {
    const claim = behaviourClaimIn(reply.text);
    if (claim) return why(claim, BEHAVIOUR_READ);
  }
  return null;
}

// A change stated as made or as Forge's to fix (ISS-1532, ISS-1676): past-tense claims of a change.
const CHANGE_DONE =
  /\b(?:i(?:'ve| have)?\s+(?:fixed|changed|updated|enabled|disabled|set|added|removed|deployed)|(?:it|this|that)\s+(?:is|has been|was)\s+(?:now\s+)?(?:fixed|changed|updated|enabled|deployed)|(?:fixed|done)\s+(?:now|already))\b|đã\s+(?:sửa|cập nhật|bật|tắt|triển khai|xử lý xong)/iu; // i18n-allow: the Vietnamese past tense of a change

/**
 * Why a reply states a change as done with no read or check in its turn (ISS-1676): a change is stated
 * only after the can, may and need check of this turn, or said plainly not checked. Null where it
 * states none, or its turn read (`thisTurn`), or no turn is on the record.
 */
function changeDoneClaim(reply: AuditedReply): string | null {
  if (!reply.reads || reply.reads.thisTurn || reply.reads.masterAnswered) return null;
  const claim = assertedStateClaimIn(reply.text, [CHANGE_DONE]);
  return claim
    ? `it says "${claim}" and this turn read nothing to check it: check what can, may and needs to change now, or say plainly it is not checked`
    : null;
}

/**
 * Why a reply's claim about what a screen shows was made with no look at it in its turn (ISS-1356):
 * it has to see it to say it. Null where it makes none, or its turn looked.
 */
function unseenScreenClaim(reply: AuditedReply): string | null {
  if (!reply.reads || reply.reads.looked) return null;
  const claim = screenClaimIn(reply.text);
  return claim ? `it says what a screen shows ("${claim}") and this turn took no look at it` : null;
}

/**
 * Why a reply's report of an act it took (a raise, a post elsewhere) has no result behind it
 * (ISS-1416, FB-824): "raised in AdminHub API's thread" when that raise was refused. Null where it
 * reports none, or an act landed in its turn or earlier in its thread (ISS-1423).
 */
function unlandedActClaim(reply: AuditedReply): string | null {
  if (!reply.reads || reply.reads.handedOn) return null;
  const claim = actClaimIn(reply.text);
  return claim
    ? `it says "${claim}" and no act landed in this turn or earlier in this thread: report an act from its result, refused or landed and where`
    : null;
}

/**
 * The verdict: every line the agent failed, and every line code found that the agent did not name;
 * a pass only where neither failed one.
 */
export function judgeReply(reply: AuditedReply, reading: SupportAuditRequest['failed']): Judgement {
  const own: ReplyFinding[] = reading.map((f) => ({ line: f.line, why: f.why, by: 'agent' }));
  const missed = codeFindings(reply).filter((c) => !own.some((o) => o.line === c.line));
  const findings = [...own, ...missed];
  const failed = [...new Set(findings.map((f) => f.line))];
  const unchecked: ReplyUnchecked[] =
    reply.reads?.answeredBefore &&
    reply.reads.followUp !== 'news' &&
    reply.reads.followUp !== 'repeat'
      ? [
          {
            line: 'one_voice',
            why: 'this reply follows an earlier answer in its thread and the semantic judge could not read whether it carries news, so a second answer is not checked: audit it again later',
          },
        ]
      : [];
  return { verdict: failed.length > 0 ? 'fail' : 'pass', failed, findings, unchecked };
}
