// The capability card of a chat upload attached to an item (ISS-1512; owner 2026-12-01, FB-894, SidCRM
// room): four documents posted in a room were answered as received, and no act carried one anywhere.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';

export const FILE_ACT_CARDS = {
  attach_file: {
    purpose:
      'Attaches one upload of a member’s message, of any type, to an issue or feedback; Forge fetches it with the chat credential your box lacks.',
    situations: [
      {
        when: 'a message’s head names `files` and the person wants them with an item',
        do: 'attach each with support.attach_file { message, n, attachTo: ISS-n | FB-n } and say they are attached, or say plainly which could not be read or attached and why',
        watch:
          'never fetch its link yourself, it answers 403 to you; an upload of another room, or an item of a project your room does not reach, is refused by name; a refusal means it is not attached, so never say you received it',
      },
    ],
    practice: [
      'A file you did not attach is never said to be received, taken or handed on; say you could not read or attach it, and why.',
    ],
    example: { message: 'Hx3kQp9mZt2LrWv8d', n: 1, attachTo: 'FB-12' },
    // ISS-1512, SidCRM room 2026-12-01: four uploads answered as received while nothing could open or attach them
    redFlag: 'Telling the person their file was received when no act attached it.',
    family: 'room.message',
    audience: ['bot'],
    scenarios: ['a docx posted in a room, told it was received and passed on to nobody'],
  },
} satisfies Partial<Record<SupportAction, CapabilityCardBody>>;
