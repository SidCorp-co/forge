// A project master's check of a draft BEFORE it posts it (ISS-2045 criterion 1): the session's
// `draft_check` admits only a room's own session, so a master got SUPPORT_NOT_THE_ROOM_SESSION and never
// read the shape. This door reads the same facts (`draft-check.ts:draftFacts`) for the master's project, as
// facts and kept nowhere. Core refuses nothing here: shortening, folding or holding is the master's.

import type {
  SupportDraftCheck,
  SupportMasterDraftCheckRequest,
} from '@forge/contracts/support-reply-audit';
import { draftFacts } from './draft-check.js';
import { type Actor, masterReach } from './master-post.js';
import { no, type Outcome } from './outcome.js';

export async function masterDraftCheck(
  actor: Actor,
  input: SupportMasterDraftCheckRequest,
  now = new Date(),
): Promise<Outcome<SupportDraftCheck>> {
  const { rooms } = await masterReach(actor.projectId, input.rid);
  if (input.rid && !rooms.some((r) => r.room.rid === input.rid)) {
    return no(
      'SUPPORT_ROOM_AMBIGUOUS',
      '/rid',
      `${input.rid} is no room your project posts in: ${rooms.map((r) => r.room.rid).join(', ') || 'none is bound'}. Nothing was checked.`,
    );
  }
  const room = rooms.find((r) => r.room.rid === input.rid) ?? rooms[0];
  const facts = draftFacts({
    text: input.draft,
    operations: room?.room.kind === 'operations',
    previous: null,
    now,
    // a master writes to the team: no product-role reading of codes here
    roles: ['technical'],
    keyPrefixes: [],
  });
  return {
    ok: true,
    value: {
      ...facts,
      budget:
        'core holds you to no posting budget: one answer per message, and a later word that only corrects it edits that post, is your discipline',
      note: `${facts.flags.length === 0 ? 'The draft keeps the room-reply shape.' : 'The draft breaks the room-reply shape.'} A question to a person is one block (an option per line, one recommending line); naming \`asks\` on a post holds it to that block. Nothing is refused or kept here: shorten, fold, edit or hold it, then post.`,
    },
  };
}
