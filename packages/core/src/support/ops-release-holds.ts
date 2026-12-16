// What holds a release not yet shipped, as a room's release read hands it to the agent (ISS-1009):
// whom it waits on and for what, since when, the approval it owes and who may give it, each issue it
// carries that is not ready and why, and the next step with its owner. Every fact is the release
// page's own answer (`GET /api/projects/:id/releases/:version`: its standing, its gates, its
// approval), never a second computation; whom its act goes to is the steward's one reading
// (`steward/release-ask.ts:releaseTakerOf`) of that page's wait, which names the master for a draft
// it cuts (`release-view.ts:draftTurn`, ISS-1043), as Needs you leaves it. sidpeak's rooms (FB-516, FB-517, FB-537, FB-539) read only a draft's state and
// issue count, tried to approve an uncut draft, and asked Forge to cut it. The agent restates this in
// the room's words: it carries no refusal code for people to read. A wait that is the project's
// delivery work (a cut, a record) reads as what it waits for, never whose act it is
// (ISS-1483): the room says what is waiting and how long, and a person is named only where one owes it.

import type { ReleaseDetail, ReleaseProof } from '@forge/contracts/releases';
import { ANY_ROOM_MEMBER } from '@forge/contracts/support-channel';
import { rulingDecidersOf } from '../knowledge/index.js';
import { releaseRunsByVersion } from '../pipeline/index.js';
import { readRelease, readReleaseStanding } from '../release-batch/index.js';
import { APPROVE_RELEASE, heldStewardOf, releaseTakerOf } from '../steward/index.js';
import { titleWords } from './room-read-words.js';
import { NO_PERSON, roomPerson, roomSay, roomWaits } from './room-voice.js';

/** What holds one release not yet shipped, in words the agent restates to a person. */
export interface ReleaseHold {
  /** Who owes the next act, by name where a person or Forge's release run does; `nobody needs to be asked` where it is delivery work. */
  waitsOn: string;
  /** What they owe, lower case after the name. */
  owes: string;
  /** `waits to cut 0.22.0, since 2026-11-06T08:45:04.000Z (35 minutes)`, or `waits on Lan to approve 0.22.0, since …`. */
  says: string;
  since: string;
  /** How long it has waited, in words. */
  waited: string;
  /** Why it waits so, as the release page says it. */
  why: string;
  /** Each reason that stands against it going out, with a person who owes its act where one does. */
  blockers: { says: string; owner: string; issues: string[] }[];
  /** The approval it owes or carries, who may give it, and where one said in chat goes. */
  approval: string;
  /** Each issue it carries that is not ready, and why. */
  notReady: { issue: string; title: string; why: string }[];
  /** The next step and its owner. */
  next: string;
}

/**
 * What Forge cannot read, said once beside every hold: a deploy it was never told of shows only once
 * recorded, so a hold never says nothing is happening.
 */
export const UNSEEN =
  'A deploy or release done outside Forge shows here only once it is recorded on the project, so a release waiting here does not mean nothing is happening. Say how long it has waited and what it waits for (and a person by name where one owes it), never that it is stuck or that nobody is working on it.';

/**
 * What a users' room reads of a release not yet live (ISS-1534): the outcome in a person's terms and who
 * owes the next act, with no version, no wait time and no count of issues or criteria, which are the
 * master's and operators' facts. A room agent that read them put them in its reply to the owner.
 */
export interface UsersReleaseHold {
  live: false;
  /** Always `not live yet`; the agent says when only where a person gave a date. */
  outcome: string;
  /** Who owes the next act where a person does; absent where it is delivery work nobody is asked for. */
  waitsOn?: string;
  /** What that person owes, without a version number. */
  owes?: string;
  approval: string;
  next: string;
}

/** A release name or text without the version it may carry (`0.63.0`, `v2.1`). */
export const withoutVersions = (text: string): string =>
  text
    .replace(/\bv?\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

/**
 * What Forge cannot read, said once beside every hold in a users' room: no wait time, no count, no
 * internal step is said to the person.
 */
export const USERS_UNSEEN =
  'A deploy or release done outside Forge shows here only once it is recorded on the project, so a release waiting here does not mean nothing is happening. Say whether it is live yet and, where a person owes the next act, who: never that it is stuck, how long it has waited, how many issues or criteria are open, or a version number.';

const PROOF_WHY: Partial<Record<ReleaseProof, string>> = {
  failing: 'a criterion failed when it was judged',
  open: 'its criteria are not all judged yet',
  unproven: 'its criteria were judged, but not every pass counts for this release yet',
};

/** `35 minutes`, `3 hours`, `2 days`. */
function waitedFor(since: string, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - Date.parse(since)) / 60_000));
  const [n, unit] =
    minutes < 120
      ? [minutes, 'minute']
      : minutes < 48 * 60
        ? [Math.round(minutes / 60), 'hour']
        : [Math.round(minutes / 1440), 'day'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

const names = (people: readonly { name: string }[]) => people.map((p) => p.name).join(', ');

/**
 * What a room does with a go or no said in chat on a release: the one wording `approvalOf` and the
 * hold's next step share (ISS-1489). Core records nothing for the agent; the agent calls the door.
 */
const RECORD_THE_GO =
  'record their plain go or no at once with support.release_decision citing their own message, then your next reply says what the door answered: what follows where it was decided, or that it is kept with nothing decided yet where it says so (an owner whose chat account is linked to no Forge account), never that it counted';

/**
 * What a room does with the owner's go said in chat on a landed release (ISS-1724, FB-1029): the one
 * act every kind of room can call. A landed release has no approval pending, so the door that
 * decides one does not take it, and a room that cannot call that door never was told to.
 */
const PROMOTE_THE_GO =
  'record their plain go at once with support.owner_forge_act { thread, message, project, act: release.promote, item: the release’s whole version } citing their own message, then your next reply says what the door answered: that their go is recorded and the release goes to production once it is promoted and its deploy recorded, or the refusal in plain words, never that it is live or promoted before the door says so';

/**
 * Who decides a release's go, by name, as people: the accounts that may give it and the members the
 * project's rulings declare by chat identity for it, whom no account is needed for (ISS-1489).
 */
async function decidersOf(projectId: string, r: ReleaseDetail): Promise<string[]> {
  const declared = (await rulingDecidersOf(projectId))
    .filter((d) => d.acts.includes('release'))
    .map((d) => (d.member === ANY_ROOM_MEMBER ? 'any member of the room' : d.member));
  return [...new Set([...r.approvers.map((p) => p.name), ...declared])];
}

/**
 * What follows a go when the release's only wait left is its production deploy's confirm: the go is
 * given and recorded, and the confirm is its own act on a project admin's account, never a second go
 * asked of the person who gave it (ISS-1489). Core confirms nothing for them; the owner's word is
 * made with `owner_forge_act`.
 */
const DEPLOY_CONFIRM_NEXT =
  'the release was approved, so nobody is asked for a go again: say plainly that their go is recorded and that the release goes on to production once its deploy is confirmed, which is the owner’s or a project admin’s own act, not theirs; where the owner says go on that deploy, confirm it as his with owner_forge_act { act: release.confirmDeploy, item: the version }';

/** Whether a release's wait is the production deploy's confirm, read through `nobody holds it` and `and N more`. */
function waitsOnDeployConfirm(act: ReleaseDetail['waitingOn']['says']['act']): boolean {
  const inner = act.vars?.act;
  if (act.key === 'standing.act.confirmProdDeploy') return true;
  return (
    (act.key === 'standing.act.noHolder' || act.key === 'standing.act.andMore') &&
    !!inner &&
    typeof inner === 'object' &&
    'key' in inner &&
    waitsOnDeployConfirm(inner as ReleaseDetail['waitingOn']['says']['act'])
  );
}

/** The approval a release owes or carries, as its page records it. */
function approvalOf(r: ReleaseDetail, deciders: readonly string[], promotable = false): string {
  const decided = r.approval?.decision ? r.approval : null;
  if (decided?.decidedBy && decided.decidedAt) {
    const said = decided.decision === 'approved' ? 'approved' : 'returned';
    return `${said} by ${decided.decidedBy.name} at ${decided.decidedAt}${decided.reason ? `: ${titleWords(decided.reason, 'reason')}` : ''}`;
  }
  if (r.draftApproval) {
    return `${r.draftApproval.decision} by ${r.draftApproval.decidedBy.name} at ${r.draftApproval.decidedAt}${r.draftApproval.reason ? `: ${titleWords(r.draftApproval.reason, 'reason')}` : ''}`;
  }
  const who =
    deciders.length > 0
      ? `${deciders.join(', ')} decide it, and so does the owner`
      : 'the owner decides it, and the project names no one else yet';
  const chat = `if the person speaking is one of them, ${promotable ? PROMOTE_THE_GO : RECORD_THE_GO}; if not, say who decides, as people`;
  if (r.approval) {
    return `asked by ${r.approval.requestedBy.name} at ${r.approval.requestedAt}, not yet given: ${who}; ${chat}`;
  }
  if (promotable) {
    const who =
      deciders.length > 0
        ? `${deciders.join(', ')} decide it, and so does the owner`
        : 'the owner decides it';
    return `its promotion is owed on the owner's go: ${who}; if the person speaking is one of them and says go, ${PROMOTE_THE_GO}; if not, say who decides, as people`;
  }
  if (!r.approvalRequired) return 'none is required before it goes out';
  if (r.state === 'draft') {
    return `owed once it is cut, not before: ${who}; ${chat}`;
  }
  return `owed: ${who}; ${chat}`;
}

/** Each issue the release carries that is not ready: named by a reason against it, or not yet proven. */
export function notReadyOf(r: ReleaseDetail): ReleaseHold['notReady'] {
  const blockers = r.gates.filter((g) => g.kind === 'blocker');
  return r.contents.flatMap((group) =>
    group.issues.flatMap((issue) => {
      const why = [
        ...blockers
          .filter((g) => g.issues.includes(issue.key))
          .map((g) => roomSay(g.says.sentence)),
        ...(PROOF_WHY[issue.proof] ? [PROOF_WHY[issue.proof] as string] : []),
      ];
      return why.length > 0
        ? [{ issue: issue.key, title: titleWords(issue.title, 'issue'), why: why.join('; ') }]
        : [];
    }),
  );
}

/** What holds this release, read from its page as the room reads it (no viewer of its own). */
export async function releaseHoldOf(
  projectId: string,
  version: string,
  now = new Date(),
  forUsers = false,
): Promise<ReleaseHold | UsersReleaseHold> {
  const r = await readRelease(projectId, version, null);
  const wait = r.waitingOn;
  const taker = await releaseTakerOf(projectId, wait, await heldStewardOf(projectId));
  const deciders = await decidersOf(projectId, r);
  const approves =
    (taker.to === 'holders' || taker.to === 'nobody') && taker.act.permission === APPROVE_RELEASE;
  const waitsOn =
    taker.to === 'master' || taker.to === 'system'
      ? NO_PERSON
      : approves
        ? deciders.length > 0
          ? deciders.join(', ')
          : 'the owner'
        : taker.to === 'holders'
          ? names(taker.holders)
          : taker.to === 'nobody'
            ? 'nobody'
            : (roomPerson(wait.says.who) ?? NO_PERSON);
  const owes = roomSay(wait.says.act);
  const waited = waitedFor(r.at, now);
  // a landed release no master settled and no owner's go promoted yet is promoted by one act (ISS-1724)
  const standing =
    r.state === 'landed'
      ? readReleaseStanding((await releaseRunsByVersion(projectId, version))[0]?.metadata)
      : null;
  const promotable =
    r.state === 'landed' &&
    r.attentionGroup !== 'done' &&
    !standing?.settled &&
    !standing?.promoted;
  const route = 'if the person wants it moved, record that on this project with support.record';
  // the steward's own reading (`release-ask.ts`) serves the web and the master; a room reads this one
  const next = promotable
    ? `if the person speaking is the owner${deciders.length > 0 ? ` or one of ${deciders.join(', ')}` : ' or a release approver'} and says go, ${PROMOTE_THE_GO}; if not, say in plain words that ${deciders.length > 0 ? `${deciders.join(', ')} decide it` : 'the owner decides it'}`
    : waitsOnDeployConfirm(wait.says.act)
      ? DEPLOY_CONFIRM_NEXT
      : approves
        ? `if the person speaking is the owner${deciders.length > 0 ? ` or one of ${deciders.join(', ')}` : ' or a declared decider'}, ${RECORD_THE_GO}; if not, say in plain words that ${deciders.length > 0 ? `${deciders.join(', ')} decide it` : 'the owner decides it and the project names no one else yet'}`
        : taker.to === 'master' || taker.to === 'system'
          ? `it is waiting to ${owes} and nobody has to be asked: say that, ${forUsers ? 'never how long, ' : 'and how long, and '}${route}`
          : taker.to === 'holders'
            ? `it is waiting on ${waitsOn} to ${owes}: say so as people; mention only the one the channel lists for it`
            : taker.to === 'nobody'
              ? `nobody on this project can ${owes} yet: say so plainly, and ${route}`
              : `it is waiting to ${owes}: nothing is owed by a person`;
  if (forUsers) {
    return {
      live: false,
      outcome: 'not live yet',
      ...(waitsOn === NO_PERSON ? {} : { waitsOn, owes: withoutVersions(owes) }),
      approval: withoutVersions(approvalOf(r, deciders, promotable)),
      next: withoutVersions(next),
    };
  }
  return {
    waitsOn,
    owes,
    says:
      waitsOn === NO_PERSON
        ? `waits to ${owes}, since ${r.at} (${waited})`
        : `waits on ${waitsOn} to ${owes}, since ${r.at} (${waited})`,
    since: r.at,
    waited,
    why:
      waitsOn === NO_PERSON
        ? `merged issues wait at the release gate for this step: ${owes}`
        : roomSay(wait.says.rule),
    blockers: r.gates
      .filter((g) => g.kind === 'blocker')
      .map((g) => ({
        says: roomSay(g.says.sentence),
        owner: roomWaits(g.owner.says.who, g.owner.says.act),
        issues: g.issues,
      })),
    approval: approvalOf(r, deciders, promotable),
    notReady: notReadyOf(r),
    next,
  };
}
