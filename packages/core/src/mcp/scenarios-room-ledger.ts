// The scenarios of the doors a master keeps its room ledger with, posting nothing (`support/master-ledger-cards.ts`):
// each the record that asked for the door, read as a master reads the card.

import type { CardScenario } from '../lessons/index.js';

export const ROOM_LEDGER_SCENARIOS: readonly CardScenario[] = [
  {
    name: 'a promise made for gwork’s thread charged to forge, which could not move it (ISS-2121)',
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
  {
    name: 'two late-reaction messages read as owed a result, though neither was (FB-1639)',
    card: 'POST /api/projects/:id/support/master-settles',
    source:
      'FB-1639 via ISS-2288 c130, 0.4.0-dev.1167: a pass line named two messages with only a late reaction; the owed list was named nowhere the master read',
    situation: 'Your pass line says two requests broke the reaction rule and a result may be owed',
    bad: 'the master guessed a route, or posted a result nobody was owed',
    good: 'read the owed list for that room and thread; a message not on it needs no result, so post nothing',
    teaches: [/one not on it needs none from you/i, /nothing owed is not “no answer yet”/i],
  },
];
