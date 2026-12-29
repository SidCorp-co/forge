// The capability cards of the traces door and its retract (ISS-1283, ISS-2355), beside their routes.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const TRACE_CARDS = {
  'POST /api/issues/:id/criteria/traces': {
    purpose:
      'Ties existing criteria to requirement BC codes by number; adds a criterion per code only where no line says it.',
    situations: [
      {
        when: 'the issue already has criteria that prove its requirement’s BCs, at any status, closed too',
        do: 'tie each line by number, `ties: [{ n, code }]`; it keeps its id and verdicts',
      },
      {
        when: 'BCs have no criterion of the issue saying them',
        do: 'add them by code; each is worded as the BC’s current wording',
      },
      {
        when: 'the issue is closed and none of its lines says the BC',
        do: 'read its shipped code first; where it delivers the BC, add by code with `deliveredIn` naming where; else trace it on the open issue building it',
      },
    ],
    practice: [
      'An add of a code a line already says is refused CRITERIA_TRACE_WORDED, naming the line to tie.',
      'A bare add to a landed issue is refused CRITERIA_TRACE_LANDED: its unjudged line would be kept by the lock.',
      'A line added in error comes back off with POST /api/issues/:id/criteria/:ref/retract while unjudged.',
    ],
    example: { ties: [{ n: 2, code: 'BC-2' }], codes: ['BC-4'] },
    redFlag:
      'Sending `codes` for BCs your lines already prove: that adds unjudged copies, which a closed issue keeps.',
    family: 'issue-work',
    audience: ['run', 'master'],
    scenarios: [
      'codes sent to tie existing lines, adding copies: epod ISS-187',
      'BC codes traced that the requirement’s head no longer holds',
      'a BC traced to a closed issue that never shipped it: FB-1760',
    ],
  },
  'POST /api/issues/:id/criteria/:ref/retract': {
    purpose: 'Takes back a trace added in error, while its criterion holds no verdict.',
    situations: [
      {
        when: 'you traced a BC to an issue whose shipped code does not deliver it',
        do: 'retract that line with the reason; an added line is retired, a tied one keeps its words',
      },
    ],
    practice: [
      'A judged line is refused CRITERION_RETRACT_JUDGED: supersede it instead.',
      'Then trace the BC on the issue building it, or record it undelivered on the requirement.',
    ],
    example: { reason: 'Nothing ISS-365 shipped delivers BC-5.' },
    redFlag: 'Leaving a wrong unjudged line on a closed issue, where no verdict can ever pass it.',
    family: 'issue-work',
    audience: ['run', 'master'],
    scenarios: ['a wrong trace taken back off a closed issue: FB-1760'],
  },
} satisfies Record<string, CapabilityCardBody>;
