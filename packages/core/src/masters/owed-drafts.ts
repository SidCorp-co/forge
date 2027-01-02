import { type GuideSlug, guideCall } from '../guides/index.js';
import { agrees } from '../lib/plural.js';
import type { UnhandledRoomMessages, WaitingRequest } from './ports.js';

const method = (slug: GuideSlug) => `\`${guideCall(slug)}\``;

const HELD_DRAFT = ` Where a draft's record names a person's hold or open question, leave it at draft with a comment saying what ends the hold.`;

export function carriersLine(carriers: { key: string }[]): string {
  if (carriers.length === 0) return '';
  const keys = carriers.map((c) => c.key);
  return ` ${keys.length} draft issue${agrees(keys.length, '', 's')} ${agrees(keys.length, 'carries', 'carry')} triaged feedback and ${agrees(keys.length, 'waits', 'wait')} to be taken on (${keys.join(', ')}): nothing takes a draft on by itself, so admit each to open (\`forge-runner api issues/<id>/transition -X POST -d '{"toStatus":"open","reason":"<why>"}'\`) and work it, or drop it saying why; ${method('issue-flow')} (Take it) is how.${HELD_DRAFT}`;
}

const ROOM_ACTIONS = '`forge-runner api projects/<projectId>/support/rooms/<roomId>/actions`';
const SHOWN = 5;

const actionsCall = (u: UnhandledRoomMessages, tool: string) =>
  `\`forge-runner api 'projects/${u.projectId ?? '<projectId>'}/support/rooms/${u.roomId}/actions?kind=refused&tool=${tool}${u.firstAt ? `&since=${u.firstAt}` : ''}'\``;

function refusedNamed(u: UnhandledRoomMessages): string {
  if (!u.messages?.length) {
    return u.threads?.length ? ` (thread ${u.threads.join(', ')})` : '';
  }
  const named = u.messages
    .slice(0, SHOWN)
    .map((m) => `${m.from} in thread ${m.thread} (message ${m.message}, refused ${m.at})`);
  const more = u.count > SHOWN ? `, and ${u.count - SHOWN} more` : '';
  return `: ${named.join(', ')}${more}; ${actionsCall(u, 'message_unhandled')} returns them`;
}

function receiverAlert(u: UnhandledRoomMessages): string {
  return ` The receiver of room ${u.roomId} failed ${u.count} times since it last placed a message (most often: ${u.cause}; last ${u.lastAt}). Its members' messages stay owed and go back to it by themselves once it answers again: put right the cause, or route it to whoever can. Its failures: ${actionsCall(u, 'receiver_failed')}.`;
}

export function unhandledRoomLine(unhandled: readonly UnhandledRoomMessages[] | undefined): string {
  if (!unhandled || unhandled.length === 0) return '';
  const causes: string[] = [];
  const checks: string[] = [];
  let receivers = '';
  for (const u of unhandled) {
    if (u.check) {
      const who = u.check.putRight ? `; to put right: ${u.check.putRight}` : '';
      checks.push(`room ${u.roomId}: ${u.check.answered}${who}`);
    } else if (u.cause !== undefined) {
      receivers += receiverAlert(u);
    } else {
      causes.push(`${u.count} in room ${u.roomId}, ${u.code}${refusedNamed(u)}`);
    }
  }
  const messages = causes.length
    ? ` A room of this project could not take member messages in the last day (${causes.join('; ')}): nothing answered them. Read each room's refused message_unhandled and held_too_long actions (${ROOM_ACTIONS}), fix or route the cause, and answer the people they came from in their threads.`
    : '';
  const unrun = checks.length
    ? ` A check of a room's chat history could not run (${checks.join('. ')}). This names no unanswered message. Forge tries the read again by itself and hands on any message it then finds missed; route what needs putting right.`
    : '';
  return messages + receivers + unrun;
}

export function intakeFailuresLine(failed: readonly { key: string; code: string }[]): string {
  if (failed.length === 0) return '';
  const keys = failed.map((f) => `${f.key} ${f.code}`);
  return ` ${failed.length} draft requirement${agrees(failed.length, '', 's')} ${agrees(failed.length, 'was', 'were')} not drafted by the intake assistant and will not be tried again (${keys.join(', ')}): read each (\`forge-runner api projects/<projectId>/requirements/<key>\`), then write its draft revision and propose it, or drop it saying why; ${method('requirement-lifecycle')} is how.`;
}

export function requestsLine(requests: WaitingRequest[]): string {
  if (requests.length === 0) return '';
  const issues = requests.filter((r) => r.kind === 'issue').map((r) => r.key);
  const reqs = requests.filter((r) => r.kind === 'requirement').map((r) => r.key);
  let line = ` This project's gate profile places you for requests a person left waiting (gate master_admitted_only off).`;
  if (issues.length > 0) {
    line += ` ${issues.length} draft issue${agrees(issues.length, '', 's')} a person filed ${agrees(issues.length, 'waits', 'wait')} to be taken on (${issues.join(', ')}): admit each to open (\`forge-runner api issues/<id>/transition -X POST -d '{"toStatus":"open"}'\`) and work it, or drop it saying why.${HELD_DRAFT}`;
  }
  if (reqs.length > 0) {
    line += ` ${reqs.length} draft requirement${agrees(reqs.length, '', 's')} ${agrees(reqs.length, 'has', 'have')} a proposed revision waiting (${reqs.join(', ')}): read each (\`forge-runner api projects/<projectId>/requirements/<key>\`), agree it where it says what to build, and break it down; ${method('requirement-lifecycle')} is how.`;
  }
  return line;
}
