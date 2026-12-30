// A master's draft check: the same facts as the session's, for its project; core refuses nothing here.

import type {
  SupportDraftCheck,
  SupportMasterDraftCheckRequest,
} from '@forge/contracts/support-reply-audit';
import { draftFacts } from './draft-check.js';
import { personWordsIn } from './draft-person-words.js';
import {
  answeredInThread,
  decidedAboutDraft,
  foundNote,
  NO_THREAD_NOTE,
} from './master-draft-answered.js';
import { earlierNote } from './master-draft-earlier.js';
import {
  noticeLinesMissing,
  noticeLinesOfThread,
  noticeMissingNote,
} from './master-draft-notice.js';
import type { Actor } from './master-post.js';
import { toldNote } from './master-post-matter.js';
import { isVoiced } from './master-voice-post.js';
import { no, type Outcome } from './outcome.js';
import { masterReach } from './post-reach.js';
import { postClaimRefusal } from './released-claim.js';
import { keyPrefixesFor } from './screen.js';
import { untrackedInThread, untrackedTakeNote } from './untracked-take.js';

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
  const written = input.rid || rooms.length === 1 ? room : undefined;
  const shape = draftFacts({
    text: input.draft,
    operations: written?.room.kind === 'operations',
    previous: null,
    now,
    roles: [],
    keyPrefixes: await keyPrefixesFor(actor.projectId),
    pictures: input.attached,
    voice: 'master',
    post: {
      projectId: actor.projectId,
      rid: written?.room.rid,
      thread: input.thread,
      ...(written ? { voiced: await isVoiced(written.room) } : {}),
    },
  });
  const unserved = await postClaimRefusal(actor.projectId, { text: input.draft }, '');
  const claimed =
    unserved && !unserved.ok
      ? unserved.refusals.map(
          (r) => `${r.code}: posting these words is refused: ${r.detail.trim()}`,
        )
      : [];
  const earlier =
    room && input.thread
      ? await earlierNote(actor.projectId, room.room.rid, input.thread, input.draft)
      : { note: '', flags: [] };
  const facts = {
    ...shape,
    flags: [...shape.flags, ...personWordsIn(input.draft), ...claimed, ...earlier.flags],
  };
  const answered =
    room && input.thread ? await answeredInThread(room.room.rid, input.thread, input.draft) : [];
  const decided = await decidedAboutDraft(actor, input.draft);
  const missing =
    room && input.thread
      ? noticeLinesMissing(input.draft, await noticeLinesOfThread(room.room.rid, input.thread))
      : [];
  const told =
    room && input.thread ? await toldNote(actor.projectId, room.room.rid, input.thread) : '';
  const takes =
    room && input.thread
      ? await untrackedInThread(actor.projectId, room.room.rid, input.thread)
      : [];
  const found = [
    earlier.note,
    told,
    untrackedTakeNote(takes),
    foundNote(answered, decided),
    noticeMissingNote(missing),
    input.thread ? '' : NO_THREAD_NOTE,
  ]
    .filter(Boolean)
    .join(' ');
  return {
    ok: true,
    value: {
      ...facts,
      ...(answered.length > 0 ? { answered } : {}),
      ...(decided.length > 0 ? { decided } : {}),
      budget:
        'core holds you to no posting budget: one answer per message, and a later word that only corrects it edits that post, is your discipline',
      note: `${facts.flags.length === 0 ? 'The draft keeps the room-reply shape.' : 'The draft breaks the room-reply shape.'} A question to a person is one block (an option per line, one recommending line); naming \`asks\` on a post holds it to that block. Nothing is refused or kept here: shorten, fold, edit or hold it, then post.${found ? ` ${found}` : ''}`,
    },
  };
}
