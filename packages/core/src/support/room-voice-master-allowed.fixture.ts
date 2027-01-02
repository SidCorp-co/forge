// The ALLOWED entries of `room-voice-scan.fixture.ts` for teaching only a project's master or a case seat reads.

import type { Allowed } from './room-voice-scan.fixture.js';

export const MASTER_TEACHING_ALLOWED: readonly Allowed[] = [
  {
    file: 'support/master-secret-grants.ts',
    reason:
      'the refusals and answers of the grant doors (ISS-2430), read by the granted project’s master calling them, never a sentence a room hears',
  },
  {
    file: 'support/master-fix-route.ts',
    phrase: 'as master-secret-grants lists it',
    reason: 'the path refusal of a grant door (ISS-2430), read by the master calling it',
  },
  {
    file: 'support/secret-link.ts',
    phrase: 'master-secret-grants',
    reason:
      'the door a granted peer writes at (ISS-2430), named in the answer to the master that granted it, never said to a room',
  },
  {
    file: 'support/room-cards.ts',
    phrase: 'a project’s master reads a thread',
    reason:
      'the support.thread card names the read a master uses when it describes this door (ISS-2288 c117): teaching for whoever reads the card, never a sentence a room hears',
  },
  {
    file: 'support/master-ledger-cards.ts',
    reason:
      'the cards of the master’s own ledger doors and reads (ISS-2288 c140), read by the master calling them, never a sentence a room hears',
  },
  {
    file: 'support/master-ruling.ts',
    reason:
      'the refusal a project’s master reads at a room session’s door, naming its own door (ISS-2288 c140), never posted in a room',
  },
  {
    file: 'support/master-settle.ts',
    reason:
      'the settle door’s refusals, read by the master calling it (ISS-2288 c112), never posted in a room',
  },
  {
    file: 'support/file-read.ts',
    phrase: 'master-carries',
    reason:
      'the carry call a master’s reads name beside a member’s files (ISS-2288 c176), never posted in a room',
  },
  {
    file: 'support/room-cards.ts',
    phrase: 'a project’s master opens a member’s picture',
    reason:
      'the support.image card names the read a master uses for this picture (ISS-2288 c140): teaching for whoever reads the card, never a sentence a room hears',
  },
  {
    file: 'support/case-cards.ts',
    reason:
      'teaches the agent the seats of a case, the project’s master among them: the case is internal and the cards hold that the room hears only its outcome, in the agent’s own words, never a round or whose hand did it',
  },
];
