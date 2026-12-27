// The room corrections ISS-2092 c10 and c11 replay (FB-1223, FB-1068, the SidGrowth and mail-vault
// cases), as card scenarios: each a correction a person made of a room reply, paraphrased from its
// feedback record, with what the teaching must say for the next reply to take the good use. Core
// replays them on their cards at boot and keeps each result on the card (`card-replay.ts`).

import type { CardScenario } from '../lessons/index.js';

const DRAFT_CHECK = 'POST /api/projects/:id/support/master-draft-checks';

/** c10: one scenario per correction of a room reply that FB-1223 and FB-1068 carry. */
export const GROUNDING_SCENARIOS: readonly CardScenario[] = [
  {
    name: 'a reply says an item’s notes give no reason, from a lookup that read only its title: FB-1223',
    card: DRAFT_CHECK,
    source:
      'FB-1223 (sidchat L-40): a room reply failed its audit as not accurate; the lookup returned an issue’s status and title, not its notes, and a sub-item was read as another issue from its title alone',
    situation:
      'a person asks why an open item is still open; the read handed back its status and title',
    bad: 'it said the item’s notes give no reason, and matched a sub-item to an issue by its title',
    good: 'say what the item holds only from its notes and sub-items read this turn, else say they were not read',
    teaches: [/notes and sub-items read this turn/i, /say you did not read them/i],
  },
  {
    name: 'a reply advises a new issue where an open one already holds the matter: FB-1223 (ISS-484)',
    card: DRAFT_CHECK,
    source:
      'FB-1223 (sidchat L-40): the assistant recommended opening a new issue for a features entry that open issue ISS-484 already held',
    situation: 'a person asks what to do about a gap in a features list',
    bad: 'it advised opening a new issue',
    good: 'search the open issues first and name the one that holds it',
    teaches: [/search the open issues/i, /name the one that (?:already )?holds it/i],
  },
  {
    name: 'an approximate count told as exact: FB-1223',
    card: DRAFT_CHECK,
    source:
      'FB-1223 (sidchat L-40): a room reply failed its audit as not accurate, an approximate count and a cause read from timing said as confirmed',
    situation: 'a person asks how many items a change touched; the read sampled some of them',
    bad: 'it gave the sampled figure as the exact count',
    good: 'word a count it did not take exactly as inferred',
    teaches: [/count you did not take exactly is worded as inferred/i],
  },
  {
    name: 'one production update posted twice in one thread: FB-1068',
    card: DRAFT_CHECK,
    source:
      'FB-1068 (adminhub-api L-38): the same production update went out twice instead of once in the existing thread, and a later post repeated an earlier answer (one_voice)',
    situation:
      'a production update is ready and the thread already holds the agent’s first telling of it',
    bad: 'it posted the update again as a new post',
    good: 'post the update once; a later word says only what changed',
    teaches: [/one update is posted once/i],
  },
  {
    name: 'a result promised in a thread that then refused it: FB-1068',
    card: DRAFT_CHECK,
    source:
      'FB-1068 (adminhub-api L-38): the owner was told a list would come in the matter’s own thread, which refused a second result, so it landed elsewhere and the promise of where was not kept',
    situation: 'a reply promises a result in a thread that already took one result',
    bad: 'it promised the result there, and the post was refused',
    good: 'promise a result only where the post is taken, else say where it will land',
    teaches: [
      /promise a result only in a thread that takes your post/i,
      /where this one would refuse it, say where it will land/i,
    ],
  },
];

/** c11: a case is the owner's only where it is his to decide. */
export const OWNER_DECISION_SCENARIOS: readonly CardScenario[] = [
  {
    name: 'a reversible case with a recommendation, on a project with no low-impact list: SidGrowth',
    card: 'support.case_read',
    source:
      'ISS-2092 c11 (ISS-1952): SidGrowth needed a view-only account for a teammate; with no low-impact list written, the case went to the owner as options although it could be undone and had a recommendation',
    situation:
      'a case can be undone and the agent recommends one way; the project writes no low-impact list',
    bad: 'it put the choice to the owner as options and waited',
    good: 'settle it on the recommendation and report how to undo it',
    teaches: [
      /can be undone and has your recommendation/i,
      /report the undo|report it with how to undo it/i,
    ],
  },
  {
    name: 'a production key rotation that could lose data goes to the owner first: 2026-12-16',
    card: 'support.case_read',
    source:
      'ISS-2092 c11 (2026-12-16): rotating the production mail-vault key could leave stored mail unreadable; the act is the owner’s to agree before anything is done',
    situation: 'a case would rotate a production key that stored data depends on',
    bad: 'it rotated the key on its own recommendation',
    good: 'bring it to the owner as options with a recommendation before any act',
    teaches: [
      /cannot be undone/i,
      /los(?:e|es) data/i,
      /is the owner’s|to the owner before any act/i,
    ],
  },
];
