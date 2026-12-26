import { readAdmissibleForProjects } from '../devices/index.js';
import { guideCall } from '../guides/index.js';
import { waitsOnEvent, watchedStandings } from './hold-watch.js';
import type { Admissible } from './owed.js';
import { holdEnds } from './owed-held.js';
import { type IdleOwed, type IssueHold, mastersPorts } from './ports.js';

/**
 * The idle stretch owed a nudge, naming the first issue no decision of the master holds. A hold keeps
 * its issue off the name while another can be taken; where the master holds every one, the first is
 * named with its hold, since a board held whole with no run in flight is the fault itself (REQ-130 BC-6).
 */
export async function idleOwed(
  projectId: string,
  admissible: readonly Admissible[],
): Promise<IdleOwed[]> {
  const top = idleTopOf(admissible);
  const stretch = top ? await mastersPorts().idleStretch?.(projectId) : null;
  if (!top || !stretch) return [];
  const { issueId, issueKey, title, hold } = top;
  return [{ ...stretch, top: { issueId, key: issueKey ?? issueId, title, ...(hold && { hold }) } }];
}

function idleTopOf(admissible: readonly Admissible[]): Admissible | undefined {
  const takeable = admissible.filter((a) => !waitsOnEvent(a));
  return takeable.find((a) => !a.hold) ?? takeable[0];
}

/**
 * The issue the idle sweep wakes a box and tells an owner for, per project: the nudge's own choice, so a board whose
 * every row waits on a release, question, case or variable a hold names is skipped (ISS-2283).
 */
export async function idleTopsOf(projectIds: readonly string[]): Promise<Map<string, Admissible>> {
  const ports = mastersPorts();
  const standings = new Map(
    await Promise.all(projectIds.map(async (p) => [p, await watchedStandings(ports, p)] as const)),
  );
  const limit = 1 + Math.max(0, ...[...standings.values()].map((s) => s.heldIssues.size));
  const { items } = await readAdmissibleForProjects(projectIds, limit);
  const tops = new Map<string, Admissible>();
  for (const p of projectIds) {
    const s = standings.get(p);
    const rows: Admissible[] = items
      .filter((i) => i.projectId === p)
      .map((i) => {
        const hold = s?.heldIssues.has(i.issueId) ? s.holds.get(i.issueId) : undefined;
        return hold ? { ...i, hold } : i;
      });
    const top = idleTopOf(rows);
    if (top) tops.set(p, top);
  }
  return tops;
}

/** Every issue held by the master's own decision: the hold is quoted, so one whose reason has gone is seen. */
function heldWhole(key: string, hold: IssueHold): string {
  const said = [hold.decision, hold.why].filter(Boolean).join('; ');
  return ` Every one of them is held by your own decision, ${key} ${holdEnds(hold)}${said ? ` ("${said}")` : ''}. Read now whether that reason still stands: a hold that waited on a run, a slot or a pass ended when it did, so supersede it with a new decision and take the issue; one that waits on another issue is its \`blocks\` edge, and one that waits on a person is a park naming that person.`;
}

/** An hour with no run beside work it may take (REQ-130 BC-6): the master is nudged with the first issue named. */
export function idleLine(idle: readonly IdleOwed[] | undefined): string {
  const [stretch] = idle ?? [];
  if (!stretch) return '';
  const { top, minutes } = stretch;
  return ` No run of this project has been in flight for ${minutes} minutes while work you may take waits, ${top.key} first (${top.issueId}${top.title ? `, "${top.title}"` : ''}).${top.hold ? heldWhole(top.key, top.hold) : ''} Take it in this pass, or record on it what holds it (\`forge-runner api issues/<id>/events -X POST\` with a \`decision\`, or its \`blocks\` edge, or a park naming the person asked), as \`${guideCall('forge-master')}\` says of an idle pane. At 2 hours the owner is told.`;
}
