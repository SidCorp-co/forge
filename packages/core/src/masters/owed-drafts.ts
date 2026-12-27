import { type GuideSlug, guideCall } from '../guides/index.js';
import { agrees } from '../lib/plural.js';
import type { UnhandledRoomMessages, WaitingRequest } from './ports.js';

const method = (slug: GuideSlug) => `\`${guideCall(slug)}\``;

const HELD_DRAFT = ` Where a draft's record names a person's hold or open question, leave it at draft with a comment saying what ends the hold.`;

/** The drafts a feedback triage routed an item to (ISS-840): the master takes each on, drops it, or leaves a held one. */
export function carriersLine(carriers: { key: string }[]): string {
  if (carriers.length === 0) return '';
  const keys = carriers.map((c) => c.key);
  return ` ${keys.length} draft issue${agrees(keys.length, '', 's')} ${agrees(keys.length, 'carries', 'carry')} triaged feedback and ${agrees(keys.length, 'waits', 'wait')} to be taken on (${keys.join(', ')}): nothing takes a draft on by itself, so admit each to open (\`forge-runner api issues/<id>/transition -X POST -d '{"toStatus":"open","reason":"<why>"}'\`) and work it, or drop it saying why; ${method('issue-flow')} (Take it) is how.${HELD_DRAFT}`;
}

const ROOM_ACTIONS = '`forge-runner api projects/<projectId>/support/rooms/<roomId>/actions`';

/**
 * Member messages a room could not take in the last day, per room and cause (ISS-1046), and those it
 * dropped with no turn taking them, named by thread until one is answered there (ISS-1417). A history
 * read that could not run is said apart, as a check, until one of that room succeeds (ISS-2283).
 */
export function unhandledRoomLine(unhandled: readonly UnhandledRoomMessages[] | undefined): string {
  if (!unhandled || unhandled.length === 0) return '';
  const causes: string[] = [];
  const checks: string[] = [];
  for (const u of unhandled) {
    if (u.check) {
      const who = u.check.putRight ? `; to put right: ${u.check.putRight}` : '';
      checks.push(`room ${u.roomId}: ${u.check.answered}${who}`);
    } else {
      const threads = u.threads?.length ? ` (thread ${u.threads.join(', ')})` : '';
      causes.push(`${u.count} in room ${u.roomId}, ${u.code}${threads}`);
    }
  }
  const messages = causes.length
    ? ` A room of this project could not take member messages in the last day (${causes.join('; ')}): nothing answered them. Read each room's refused message_unhandled and held_too_long actions (${ROOM_ACTIONS}), fix or route the cause, and answer the people they came from in their threads.`
    : '';
  const unrun = checks.length
    ? ` A check of a room's chat history could not run (${checks.join('. ')}). This names no unanswered message. Forge tries the read again by itself and hands on any message it then finds missed; route what needs putting right.`
    : '';
  return messages + unrun;
}

/** Draft requirements the intake assistant could not draft (ISS-772): the master drafts each, or drops it. */
export function intakeFailuresLine(failed: readonly { key: string; code: string }[]): string {
  if (failed.length === 0) return '';
  const keys = failed.map((f) => `${f.key} ${f.code}`);
  return ` ${failed.length} draft requirement${agrees(failed.length, '', 's')} ${agrees(failed.length, 'was', 'were')} not drafted by the intake assistant and will not be tried again (${keys.join(', ')}): read each (\`forge-runner api projects/<projectId>/requirements/<key>\`), then write its draft revision and propose it, or drop it saying why; ${method('requirement-lifecycle')} is how.`;
}

/**
 * The requests a profile with `master_admitted_only` off hands the master (REQ-76 BC-9): it takes
 * each on itself, the person's word being the agreement such a profile asks for.
 */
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
