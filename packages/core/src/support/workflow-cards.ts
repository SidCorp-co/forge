// The capability cards of a room agent's own reads and edits of its project's workflow designs
// (ISS-1545, REQ-116 BC-1 to BC-3). A person in the room says what a flow should do differently; until
// now the agent could only hand that to the master, and no edit of a design left a record of who made
// it and why. The log is a read over the design's own revisions, so an edit and its entry are one write.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';

const THREAD = 'w2NZNL75fXT83G3WB';

export const WORKFLOW_ACT_CARDS = {
  workflow: {
    purpose: 'Reads your workflow designs and the log of their revisions.',
    situations: [
      {
        when: 'a person asks how a flow works, or what changed in it and why',
        do: 'support.workflow { flow } for the design and its log, newest first; support.workflow {} lists the flows first',
        watch:
          'answer from the document and the log you read this turn, never from an earlier turn: the design moves',
      },
      {
        when: 'you are about to change a design',
        do: 'read it with support.workflow { flow } and keep its `revision`: the change is written against it',
      },
    ],
    practice: [
      'The log is the design’s own revisions, newest first; an entry names who wrote it, when, why, and the steps and lines it changed with what they read before and after.',
    ],
    example: { flow: 'post-discharge' },
    redFlag:
      'Saying how a flow works, or why it changed, from memory or the code instead of the design and its log.',
    family: 'design',
    audience: ['bot'],
    scenarios: ['a flow’s change asked about in the room and answered without its log'],
  },
  workflow_edit: {
    purpose: 'Edits a workflow design in the case; the log keeps who, when, why.',
    situations: [
      {
        when: 'a case changes what a flow does: a step, its order, a rule or a line between steps',
        do: 'read it with support.workflow { flow }, then support.workflow_edit { thread, flow, baseRevision, document, why } with the whole design as it should now read, in the same case; you call no propose',
        watch:
          'a design that moved since you read it is refused, so read it again; the edit is made and logged at once and blocks no work, so say it is made and logged; the project’s approver may review it afterwards, and a review never blocks',
      },
    ],
    practice: [
      'Write why in a line a person reads in the log: what changed the flow, not what you edited.',
      'The entry is made by the write itself; a draft, or a change that leaves the design as it was, answers `unlogged` with the reason, so say so and do not claim an entry.',
    ],
    example: {
      thread: THREAD,
      flow: 'post-discharge',
      baseRevision: 3,
      document: { version: 2, flow: 'post-discharge', steps: ['…the whole design…'] },
      why: 'A discharge with no follow-up date now books a nurse call within 48 hours.',
    },
    redFlag:
      'Leaving a change to a flow for someone else to draw and propose, where the room’s case already decided it and the design is yours to edit.',
    family: 'design',
    audience: ['bot'],
    scenarios: ['a flow’s logic changed in the room and left undrawn'],
  },
} satisfies Partial<Record<SupportAction, CapabilityCardBody>>;
