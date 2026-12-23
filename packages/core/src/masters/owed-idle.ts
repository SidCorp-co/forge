import { guideCall } from '../guides/index.js';
import type { Admissible } from './owed.js';
import { type IdleOwed, mastersPorts } from './ports.js';

export async function idleOwed(
  projectId: string,
  admissible: readonly Admissible[],
): Promise<IdleOwed[]> {
  const top = admissible.find((a) => !a.hold);
  const stretch = top ? await mastersPorts().idleStretch?.(projectId) : null;
  if (!top || !stretch) return [];
  return [
    {
      ...stretch,
      top: { issueId: top.issueId, key: top.issueKey ?? top.issueId, title: top.title },
    },
  ];
}

/** An hour with no run beside work it may take (REQ-130 BC-6): the master is nudged with the first issue named. */
export function idleLine(idle: readonly IdleOwed[] | undefined): string {
  const [stretch] = idle ?? [];
  if (!stretch) return '';
  const { top, minutes } = stretch;
  return ` No run of this project has been in flight for ${minutes} minutes while work you may take waits, ${top.key} first (${top.issueId}${top.title ? `, "${top.title}"` : ''}). Take it in this pass, or record on it what holds it (\`forge-runner api issues/<id>/events -X POST\` with a \`decision\`, or its \`blocks\` edge, or a park naming the person asked), as \`${guideCall('forge-master')}\` says of an idle pane. At 2 hours the owner is told.`;
}
