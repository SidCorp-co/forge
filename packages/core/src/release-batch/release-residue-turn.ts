// A draft that is wholly residue: each issue is recorded on the one shipped release holding its own
// landing (ISS-2276 c7), through the one door the gate names too, and an issue whose close refusal
// still stands waits on that refusal, never on a record the door would refuse (ISS-2276 c34).

import type { ReleaseWaitingKind } from '@forge/contracts/releases';
import { say } from '@forge/contracts/said';
import type { WaitingSays } from '@forge/contracts/standing';
import { type ResidueHeld, residueSaid } from './owed-pairs.js';

export function residueTurn<T>(
  projectId: string,
  residue: readonly ResidueHeld[],
  turn: (group: 'waiting', kind: ReleaseWaitingKind, says: WaitingSays) => T,
): T {
  const route = `POST /api/projects/${projectId}/shipped-in-records`;
  const who = say('standing.who.master');
  const open = residue.filter((r) => r.refused === null);
  const refused = residue.filter((r) => r.refused !== null);
  const [only] = residue;
  if (refused.length === 0 && residue.length === 1 && only) {
    return turn('waiting', 'agent', {
      who,
      act: say('standing.act.recordResidue', { v: only.version }),
      rule: say('releases.rule.residueHeld', { v: only.version, route }),
    });
  }
  if (refused.length === 0) {
    const versions = residueSaid(residue);
    return turn('waiting', 'agent', {
      who,
      act: say('standing.act.recordResidueEach', { versions }),
      rule: say('releases.rule.residueHeldEach', { versions, route }),
    });
  }
  const held = residueSaid(refused, true);
  if (open.length === 0) {
    return turn('waiting', 'agent', {
      who,
      act: say('standing.act.settleResidueRefusal', { refused: held }),
      rule: say('releases.rule.residueRefused', { refused: held, route }),
    });
  }
  const versions = residueSaid(open);
  return turn('waiting', 'agent', {
    who,
    act: say('standing.act.recordResidueEach', { versions }),
    rule: say('releases.rule.residueHeldPartly', { versions, refused: held, route }),
  });
}
