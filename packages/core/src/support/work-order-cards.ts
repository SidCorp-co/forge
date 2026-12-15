// The capability card of a room agent's work order (ISS-1785, REQ-128 BC-1/BC-2). Taught here, never
// enforced beyond the kernel checks of `work-order-act.ts`: the room's delegation, its session's project,
// the member's own message. What the order says, and the steps that follow its landing, are the agent's
// judgment, taught in the card the agent reads as it acts.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';

export const WORK_ORDER_ACT_CARDS = {
  work_order: {
    purpose:
      'Orders work of the project’s own hands (a build and a push), kept until its result returns as your next turn, also if a session or pane is replaced meanwhile.',
    situations: [
      {
        when: 'a member of a team-only room asks for a fix or a change and this room’s binding delegates it (support.keep_moving is refused by name where it does not)',
        do: 'support.work_order { project, thread, message, work, issue? } citing the member’s message, then end the turn with nothing posted; when the result arrives as the thread’s next turn, say once what changed and where it runs',
        watch:
          'the order is for the build and the push only; the merge mark, the release and a non-production deploy are yours, made one at a time with support.keep_moving { do: land | release_cut | deploy } as the result and the delegation allow, each written on the issue',
      },
      {
        when: 'a session change leaves a member’s earlier order unanswered (the ledger still holds it)',
        do: 'file nothing again: ordering from the same message returns the order already held and its state; wait for its result',
      },
    ],
    practice: [
      'One order per member message; say the outcome wanted and where it must reach, never a password or a key.',
      'Without a delegation the same need goes in a case with the master and the owner (support.case_say); production stays with the release decider’s go whatever is delegated.',
    ],
    example: {
      project: 'sid-desk',
      thread: '8f3k2',
      message: 'Qd7xW2mPz',
      work: 'Fix the export dropping the size column for products without variants, push it, and reach dev.',
      issue: 'ISS-1800',
    },
    redFlag:
      'Telling the member it is being done before an order is filed, or ordering the same message twice, or reaching past dev.',
    family: 'room.hand-on',
    audience: ['bot'],
    scenarios: [
      'a room agent promised a fix in a team room and filed no order, so the work was lost when its session changed',
    ],
  },
} satisfies Partial<Record<SupportAction, CapabilityCardBody>>;
