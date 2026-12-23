// The room agent's guide: core carries its index line and the doors whose cards are rendered beneath
// it. The text is read from the teaching snapshots (REQ-140), as four entries in order because a text
// passes the session budget only below 16,384 bytes (`knowledge/teaching-slugs.ts:TAUGHT_GUIDE_PARTS`).
// A project's or its organization's knowledge entry `room-agent-guide` stands in for it
// (`support/room-guide.ts`).

import type { TaughtGuide } from './types.js';

export const ROOM_AGENT_GUIDE: TaughtGuide = {
  slug: 'room-agent',
  audience: 'agent',
  title: 'The room agent: how to work, by situation',
  index: { gives: 'a room agent acts, by situation', when: 'you answer a person in a room' },
  summary:
    "A room agent's detail by situation: deciding a message, knowing who it answers, answering, consent, where work stands and handing it over.",
  version: 34,
  // the acts this guide works through, in the order its sections reach them; each card is the one
  // text that teaches its act, so the text says none of it again
  doors: [
    'support.decide',
    'support.thread',
    'support.search',
    'support.asker',
    'support.member',
    'support.rule',
    'support.reply',
    'support.silent',
    'support.react',
    'support.edit',
    'support.image',
    'support.file_text',
    'support.attach_file',
    'support.sheet',
    'support.data_read',
    'support.holds',
    'support.look',
    'support.render',
    'support.secret_link',
    'support.route',
    'support.run',
    'support.read',
    'support.propose_fix',
    'support.agree',
    'support.record',
    'support.releases',
    'support.release_decision',
    'support.case_say',
    'support.case_read',
    'support.case_wait',
    'support.system',
    'support.keep_moving',
    'support.workflow',
    'support.workflow_edit',
    'support.deployment',
    'support.issues',
    'support.ask_owner',
    'support.technical',
    'support.owner_forge_act',
    'support.audit',
  ],
  taught: true,
};
