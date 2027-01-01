import { readAdmissibleForProjects } from '../devices/index.js';
import { guideCall } from '../guides/index.js';
import { heldQuiet, watchedStandings } from './hold-watch.js';
import type { Admissible } from './owed.js';
import { holdEnds } from './owed-held.js';
import { type IdleOwed, type IssueHold, mastersPorts } from './ports.js';

// REQ-130 BC-6: the nudge names the first row no hold keeps; a row waiting on an event, or held to a date a finished pass has read (FB-1548 c1), is skipped by the nudge and the sweep alike (ISS-2283).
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

/** The rows a master may take now: none waiting on an event, none held to a date a finished pass read. */
export const takeableRows = <A extends { hold?: IssueHold }>(rows: readonly A[]): A[] =>
  rows.filter((a) => !heldQuiet(a));

function idleTopOf(admissible: readonly Admissible[]): Admissible | undefined {
  const takeable = takeableRows(admissible);
  return takeable.find((a) => !a.hold) ?? takeable[0];
}

/** Whether each project has a row it may take now, by the rule the idle and free-slot lines read (REQ-148 BC-2). */
export async function takeableOf(projectIds: readonly string[]): Promise<Map<string, number>> {
  const rows = await heldRowsOf(projectIds);
  return new Map(projectIds.map((p) => [p, takeableRows(rows.get(p) ?? []).length]));
}

async function heldRowsOf(projectIds: readonly string[]): Promise<Map<string, Admissible[]>> {
  const ports = mastersPorts();
  const standings = new Map(
    await Promise.all(projectIds.map(async (p) => [p, await watchedStandings(ports, p)] as const)),
  );
  const limit = 1 + Math.max(0, ...[...standings.values()].map((s) => s.heldIssues.size));
  const { items } = await readAdmissibleForProjects(projectIds, limit);
  const byProject = new Map<string, Admissible[]>();
  for (const p of projectIds) {
    const s = standings.get(p);
    const rows: Admissible[] = items
      .filter((i) => i.projectId === p)
      .map((i) => {
        const hold = s?.heldIssues.has(i.issueId) ? s.holds.get(i.issueId) : undefined;
        return hold ? { ...i, hold } : i;
      });
    byProject.set(p, rows);
  }
  return byProject;
}

export async function idleTopsOf(projectIds: readonly string[]): Promise<Map<string, Admissible>> {
  const tops = new Map<string, Admissible>();
  for (const [p, rows] of await heldRowsOf(projectIds)) {
    const top = idleTopOf(rows);
    if (top) tops.set(p, top);
  }
  return tops;
}

export async function outageBoardOf(
  projectId: string,
): Promise<{ waiting: boolean; quietlyHeld: boolean }> {
  const rows = (await heldRowsOf([projectId])).get(projectId) ?? [];
  return { waiting: idleTopOf(rows) !== undefined, quietlyHeld: rows.some(heldQuiet) };
}

function heldWhole(key: string, hold: IssueHold): string {
  const said = [hold.decision, hold.why].filter(Boolean).join('; ');
  return ` Every one of them is held by your own decision, ${key} ${holdEnds(hold)}${said ? ` ("${said}")` : ''}. Read now whether that reason still stands: a hold that waited on a run, a slot or a pass ended when it did, so supersede it with a new decision and take the issue; one that waits on another issue is its \`blocks\` edge, and one that waits on a person is a park naming that person.`;
}

export function idleLine(idle: readonly IdleOwed[] | undefined): string {
  const [stretch] = idle ?? [];
  if (!stretch) return '';
  const { top, minutes } = stretch;
  return ` No run of this project has been in flight for ${minutes} minutes while work you may take waits, ${top.key} first (${top.issueId}${top.title ? `, "${top.title}"` : ''}).${top.hold ? heldWhole(top.key, top.hold) : ''} Take it in this pass, or record on it what holds it (\`forge-runner api issues/<id>/events -X POST\` with a \`decision\`, or its \`blocks\` edge, or a park naming the person asked), as \`${guideCall('forge-master')}\` says of an idle pane. At 2 hours the owner is told.`;
}
