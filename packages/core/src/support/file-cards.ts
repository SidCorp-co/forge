// The capability cards of a chat upload: attached to an item (ISS-1512; owner 2026-12-01, FB-894, SidCRM
// room: four documents posted in a room were answered as received, and no act carried one anywhere) and
// read as text (ISS-1514).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';

export const FILE_ACT_CARDS = {
  file_text: {
    purpose:
      'Reads a docx, pdf or text upload of a member’s message as text, cut to a cap, fetched with the chat credential your box lacks.',
    situations: [
      {
        when: 'a message’s head names `files` and the answer depends on what a file says',
        do: 'read each with support.file_text { message, n } before you answer, and answer from its text; say plainly which you could not read and why',
        watch:
          'a type with no text (a sheet, an archive, a picture) is refused by name: attach it with support.attach_file; a cut text says so in `truncated`, so never answer as if you read past it',
      },
    ],
    practice: [
      'A file you did not read is never answered about; say you could not read it, and why.',
    ],
    example: { message: 'Hx3kQp9mZt2LrWv8d', n: 1 },
    // ISS-1514, from ISS-1512 (SidCRM room 2026-12-01): no act returned a document's content, so the agent answered about files it never read
    redFlag: 'Answering about a file you were handed without reading it with support.file_text.',
    family: 'room.message',
    audience: ['bot'],
    scenarios: ['a docx posted in a room and answered about without being read'],
  },
  attach_file: {
    purpose:
      'Attaches one upload of a member’s message, of any type and a picture too, to an issue or feedback (support.file_text reads it); fetched with the chat credential you lack.',
    situations: [
      {
        when: 'a message’s head names `files` and the person wants them with an item',
        do: 'read a docx, pdf or text with support.file_text { message, n }, and attach each with support.attach_file { message, n, attachTo: ISS-n | FB-n } (or { message, file: id } by the id its head names, or { message, picture: n } for a picture) and say they are attached, or say plainly which could not be read or attached and why',
        watch:
          'never fetch its link yourself, it answers 403 to you; an upload of another room, or an item of a project your room does not reach, is refused by name; name an upload one way only (n, file or picture); a refusal means it is not attached, so never say you received it',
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
