// The capability cards of the job cancel (ISS-1251) and retry (ISS-2420) doors, beside their routes (`lifecycle-routes.ts`),
// keyed by the door as the published contract lists it and built into the door catalog by
// `mcp/rest-cards.ts`. Written from its use on forge between 2026-10-17 and 2026-11-16.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const JOB_REST_CARDS = {
  'POST /api/jobs/:id/cancel': {
    purpose: 'Cancels a queued or running job of the project, with the reason.',
    situations: [
      {
        when: 'a job was started on the wrong issue or input, or its work is no longer wanted',
        do: 'cancel it with the reason; the box stops its session',
      },
    ],
    practice: [
      'A job that finished is not undone by this: its records stand.',
      'A cancel queues no replacement: the work it held is dropped unless someone asks for it again with POST /api/jobs/:id/retry.',
    ],
    example: { reason: 'Started on ISS-640 by mistake; ISS-641 was meant.' },
    // forge: its one call in the window landed (a master's onboarding job, 2026-11-01)
    redFlag:
      'Cancelling a slow job that is still making progress, instead of reading its events first.',
    family: 'issue-work',
    audience: ['master'],
    scenarios: ['a master’s onboarding job cancelled with the reason, 2026-11-01'],
  },
  'POST /api/jobs/:id/retry': {
    purpose:
      'Queues a new job of the same kind and payload for the same work as a stopped job, naming it and the reason.',
    situations: [
      {
        when: 'a job pane stopped on a usage limit, a changed login or a silent pane, and its work is still wanted',
        do: 'retry the stopped job with the reason; the new job starts fresh on the login active on the box that takes it',
      },
    ],
    practice: [
      'A job still queued, dispatched or held is not retried: cancel it first, or resume a held one.',
      "Never continue a stopped session on another account: the retry never carries the stopped job's session.",
      'Read the retry on the job (`retry`) and on the steward run it ran as (`jobRetry`).',
    ],
    example: { reason: 'Its pane stopped on the usage limit when the box login changed.' },
    redFlag:
      'Cancelling a stopped job and leaving it there, or copying its session to another account, instead of retrying it.',
    family: 'issue-work',
    audience: ['master'],
    scenarios: ['a steward follow-through stopped on a usage limit, retried by the master'],
  },
} satisfies Record<string, CapabilityCardBody>;
