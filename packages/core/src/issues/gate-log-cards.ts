import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

const SHA = 'c82e7d7c3a339c5035efea3bcbb8b6f45c9510ee';

export const GATE_LOG_CARDS = {
  'POST /api/issues/:id/gate-log': {
    purpose:
      'Records the landing gate’s whole log against the commit it ran at; the merge mark records its exit and the issue shows it.',
    situations: [
      {
        when: 'the change has landed, or a mark answered a warning that no gate log is recorded at its commit',
        do: 'run the gate as `gate; echo GATE_EXIT=$?` at the landed commit, then send `head` (the whole 40-hex sha it ran at) and the whole log',
        watch:
          'a log whose last non-empty line is no `GATE_EXIT=<code>` is refused GATE_LOG_NO_EXIT_LINE and writes nothing',
      },
      {
        when: 'the gate ran at the head of the passing merge check that covers the landing',
        do: 'send that head: the mark records a log at the landed commit or at that head, a GATE_EXIT=0 first',
      },
    ],
    practice: [
      'Send the whole log, never a tail: only its last line counts, and a GATE_EXIT=0 earlier in a log that goes on is a gate not read to its end.',
      'Send `run` naming your run where the box holds no lease on the issue.',
    ],
    example: { head: SHA, log: 'verify: 41 checks passed\nGATE_EXIT=0' },
    redFlag: 'Pasting a tail or a summary of the gate as its log, or writing GATE_EXIT=0 by hand.',
    family: 'issue-landing',
    audience: ['run', 'master'],
    scenarios: ['a landing proven by a gate tail someone read: ISS-1993'],
  },
} satisfies Record<string, CapabilityCardBody>;
