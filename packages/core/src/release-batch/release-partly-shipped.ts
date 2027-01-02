// A shipped release whose site correction says a site never went live (ISS-2276 c16, c18): it reads
// partly shipped and waits on whoever that site waits on, until evidence records it live. One whose
// open criteria are all declared post-deploy keeps its record open for their live verdicts (c14).

import type { ReleaseWaitingKind } from '@forge/contracts/releases';
import { say } from '@forge/contracts/said';
import type { WaitingSays } from '@forge/contracts/standing';

export function partlyShippedTurn<T>(
  f: {
    projectId: string;
    version: string;
    missingSites?: readonly { site: string; waitsOn: string | null }[];
  },
  turn: (group: 'waiting', kind: ReleaseWaitingKind, says: WaitingSays) => T,
): T | null {
  const missing = f.missingSites ?? [];
  if (missing.length === 0) return null;
  const sites = missing.map((m) => m.site).join(', ');
  const named = [...new Set(missing.flatMap((m) => (m.waitsOn ? [m.waitsOn] : [])))];
  return turn('waiting', named.length > 0 ? 'person' : 'agent', {
    who:
      named.length > 0
        ? say('standing.who.named', { name: named.join(', ') })
        : say('standing.who.master'),
    act: say('standing.act.deployMissingSite', { sites }),
    rule: say('releases.rule.partlyShipped', {
      sites,
      route: `POST /api/projects/${f.projectId}/releases/${f.version}/site-corrections`,
    }),
  });
}

export function postDeployOwedTurn<T>(
  f: { version: string; liveOwed?: number; independentJudge?: boolean },
  turn: (group: 'waiting', kind: ReleaseWaitingKind, says: WaitingSays) => T,
): T | null {
  const n = f.liveOwed ?? 0;
  if (n === 0) return null;
  const criteria = n === 1 ? 'criterion' : 'criteria';
  return turn('waiting', 'agent', {
    who: f.independentJudge ? say('standing.who.independentJudge') : say('standing.who.master'),
    act: say('standing.act.judgeShipped', {
      criteria: `${n} post-deploy ${criteria} of ${f.version}`,
    }),
    rule: say('releases.rule.postDeployOwed', { n, criteria }),
  });
}
