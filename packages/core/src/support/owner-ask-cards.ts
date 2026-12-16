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
      'The owner’s evening summary lists the day’s asks with their record, status and what each waits on, and names an ask past its due with no word since.',
      'Say a word on it (`PATCH …/owner-asks/:ask`) when you move it, so it is not read as slipped.',
    ],
    example: {
      askedBy: 'roto',
      source: 'DM, 2026-12-16',
      what: 'Find why ISS-300 sat at needs_info after the ruling and tell him.',
      carriedBy: 'forge master',
      dueAt: '2026-12-17T10:00:00+07:00',
      issueId: '8c1d6f5e-3a7b-4d29-9e0f-2b4a6c8d0e1f',
    },
    redFlag:
      'Telling the owner yes in a room or a DM and writing no record, so the ask lives only in a pane that then exits.',
    family: 'rooms',
    audience: ['master', 'bot'],
    scenarios: [
      'an owner’s ruling relayed into a master pane that exited, so nothing carried it (adminhub-api ISS-300)',
    ],
  },
  'PATCH /api/projects/:id/support/owner-asks/:ask': {
    purpose:
      'Says a word on an owner ask you carry: its note, what it waits on, a new due, or that it is done or dropped.',
    situations: [
      {
        when: 'the ask moved, or you are about to miss its due',
        do: 'update it with a note and, where the due moves, the new dueAt: any update restarts its past-due clock',
      },
      {
        when: 'the owner has what he asked, or it will not be done',
        do: 'set status done, or dropped with why in note; a settled ask takes no further update',
        watch: 'SUPPORT_OWNER_ASK_SETTLED on a second update; a new ask is a new record',
      },
    ],
    practice: ['One word is enough: the summary shows your note beside its status.'],
    example: { note: 'Cause found: the ruling was relayed into a pane only.', status: 'done' },
    redFlag: 'Letting an ask pass its due with no word, so the owner reads it as slipped.',
    family: 'rooms',
    audience: ['master', 'bot'],
    scenarios: ['an ask past its due with no update shown to the owner as slipped'],
  },
  'GET /api/projects/:id/support/owner-asks': {
    purpose: 'Lists the project’s open owner asks and those settled this week, newest first.',
    situations: [
      {
        when: 'you take over a pane, or begin a pass',
        do: 'read what the owner asked and has not been answered, and say a word on each you carry',
      },
    ],
    practice: ['Each row carries its due and whether it has slipped.'],
    example: {},
    redFlag: 'Starting a pass without reading the asks the owner is waiting on.',
    family: 'rooms',
    audience: ['master', 'bot'],
    scenarios: ['a replacement pane never read the owner asks its predecessor held'],
  },
} satisfies Record<string, CapabilityCardBody>;
