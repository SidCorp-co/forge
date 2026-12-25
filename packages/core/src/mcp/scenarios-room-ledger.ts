// The scenarios of the doors a master keeps its room ledger with, posting nothing (`support/master-ledger-cards.ts`):
// each the record that asked for the door, read as a master reads the card.

import type { CardScenario } from '../lessons/index.js';

export const ROOM_LEDGER_SCENARIOS: readonly CardScenario[] = [
  {
    name: 'a promise made for gwork’s thread charged to the forge master, which could not move it (ISS-2121)',
    card: 'POST /api/projects/:id/support/master-promises/:promise',
    source:
      'ISS-2121, roto 2026-12-23: promise 0cb34d2d (the apply:true check) surfaced due in the forge pass, made for gwork’s thread',
    situation: 'Your owed line lists a promise whose matter is another project’s',
    bad: 'the forge master carried it pass after pass, with no door to hand it on',
    good: 'move it with `to` naming that project and a reason, posting nothing',
    teaches: [/move it with `to`/i, /SUPPORT_PROMISE_NOT_YOURS/],
  },
  {
    name: '51 owed messages in #sidchat-ai already answered, settled only by posting (FB-1355)',
    card: 'POST /api/projects/:id/support/master-settles',
    source:
      'FB-1355 via ISS-2236, sidchat master 2026-12-24: 51 owed messages all answered in their threads; only a post settled them',
    situation: 'Messages on your owed line were already answered later in their thread',
    bad: 'the master could clear them only by posting into each person’s thread',
    good: 'settle them naming the answering message and why; post only where words are still owed',
    teaches: [/settle it: `rid`, `thread`, `messages`/i, /a settle is never a way to skip one/i],
  },
];
