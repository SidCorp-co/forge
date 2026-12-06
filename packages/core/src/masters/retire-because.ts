import { type Said, say } from '@forge/contracts/said';
import type { MasterJudged } from './verdict.js';

const minutes = (seconds: number) => Math.floor(seconds / 60);

/** Why an idle master is retired: its pane's last event, how long it has had no work, and its children. */
export function retireBecause(facts: MasterJudged): Said {
  const { noWorkForSeconds, pane, children } = facts.idle;
  const declared =
    children.total === 0
      ? say('masters.verdict.noChildDeclared')
      : say('masters.verdict.childrenClosed', {
          n: children.total,
          last:
            children.lastClosedAgoSeconds === null
              ? null
              : say('masters.verdict.lastClosedAgo', { m: minutes(children.lastClosedAgoSeconds) }),
        });
  return say('masters.verdict.retire', {
    event: String(pane?.lastEvent),
    m: minutes(pane?.lastEventAgoSeconds ?? 0),
    idle: minutes(noWorkForSeconds ?? 0),
    declared,
  });
}
