// The capability cards of the owner-ask record (ISS-1855, REQ-130 BC-4): taught here, never enforced
// beyond the kernel checks of `owner-ask-store.ts`. Whether a request is an owner's ask, and what to
// say of it, is the agent's judgment; the card is where an agent that took one learns the record exists.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const OWNER_ASK_REST_CARDS = {
  'POST /api/projects/:id/support/owner-asks': {
    purpose:
      'Records an ask the owner made of you in a room or a DM, with who carries it and when it falls due, the moment you take it.',
    situations: [
      {
        when: 'the owner asks you for something in a room or a DM and you take it',
        do: 'record it now: askedBy, what (in your words), carriedBy (you or your role), dueAt (when you will have answered or finished, in the future), and waitsOn or issueId where it waits on a person or is carried by an issue',
        watch:
          'a dueAt that is not in the future is refused SUPPORT_OWNER_ASK_DUE_PAST; an ask you only said yes to, with no record, is the one the owner finds lost',
      },
    ],
    practice: [
      'A dueAt on a later day than today needs waitsOn naming what blocks or waits, or an issue with an open blocks edge; a promise naming nothing is answered with a `flag` and the owner is told. Work nothing blocks is promised for today. A reply that takes the ask is marked `tookAsk` on support.reply.',
      'The owner’s evening summary lists the day’s asks with their record, status and what each waits on, and names an ask past its due with no word since.',
      'Say a word on it (`PATCH …/owner-asks/:ask`) when you move it, so it is not read as slipped; a pane that begins reads the open ones first (`GET …/owner-asks`).',
    ],
    example: {
      askedBy: 'roto',
      source: 'DM, 2026-12-16',
      what: 'Find why ISS-300 sat at needs_info after the ruling and tell him.',
      carriedBy: 'the room agent',
      dueAt: '2026-12-17T10:00:00+07:00',
      issueId: '8c1d6f5e-3a7b-4d29-9e0f-2b4a6c8d0e1f',
    },
    redFlag:
      'Telling the owner yes in a room or a DM and writing no record, so the ask lives only in a pane that then exits.',
    family: 'rooms',
    audience: ['master', 'bot'],
    scenarios: [
      'an owner’s ruling relayed into a session that then ended, so nothing carried it (adminhub-api ISS-300)',
    ],
  },
  'PATCH /api/projects/:id/support/owner-asks/:ask': {
    purpose:
      'Says a word on an owner ask you carry: its note, what it waits on, a new due, a corrected what, or that it is done or dropped.',
    situations: [
      {
        when: 'the ask moved, or you are about to miss its due',
        do: 'write a note on it and, where the due changes, the new dueAt; a note counts as a word, so the ask no longer reads as slipped',
      },
      {
        when: 'the owner has what he asked, or it will not be done',
        do: 'set status done, or dropped with why in note; a settled ask takes no further update',
        watch: 'SUPPORT_OWNER_ASK_SETTLED on a second update; a new ask is a new record',
      },
      {
        when: 'the record has overtaken the ask’s words: the feedback or issue it names was verified, shipped or closed, or its reason no longer holds',
        do: 'correct it with `correction: { what, why }`: the ask as it stands now, and what overtook the old words; the old words are kept with who replaced them and why, and the evening notice reads the new what',
        watch:
          'a note alone leaves the old what standing under it; a settled ask takes no correction (SUPPORT_OWNER_ASK_SETTLED)',
      },
    ],
    practice: [
      'One word is enough: the evening notice leads the ask with your newest note, and with what the record now says of the feedback or issue its what names.',
    ],
    example: { note: 'Cause found: the ruling was relayed into a pane only.', status: 'done' },
    redFlag: 'Letting an ask pass its due with no word, so the owner reads it as slipped.',
    family: 'rooms',
    audience: ['master', 'bot'],
    scenarios: [
      'an ask past its due with no update shown to the owner as slipped',
      'an ask whose reason the record overtook, repeated to the owner word for word (sid-sso FB-1942)',
    ],
  },
} satisfies Record<string, CapabilityCardBody>;
