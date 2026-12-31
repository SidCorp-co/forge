// The capability card of the watch door (ISS-1638), kept beside the issue cards it is spread into.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const WATCH_CARDS = {
  'POST /api/issues/:id/watches': {
    purpose:
      'Stores a live criterion as a watch on the issue: what Forge already logs should show the expected behaviour, and never the bad pattern, by a deadline.',
    situations: [
      {
        when: 'a criterion can only be seen on live traffic, such as what a room agent says to people',
        do: 'store a watch instead of holding the close: its source, an expectedPattern, a badPattern and a deadline',
        watch: 'a source core cannot read is refused by name, never stored to stay silent',
      },
      {
        when: 'the criterion is seen in what a SidCorp Auto workflow does when it runs (a step it logs, an error it hits), not in what Forge logs',
        do: 'watch the platform run log: source `workflow_runs` with `scope.workflow` the workflow code; the patterns match each step of a run started after the watch is stored',
        watch:
          'a project with no SidCorp Auto connection, or a workflow its store does not hold, is refused by name and nothing is stored',
      },
      {
        when: 'two bindings connect the same store, such as a preview and a production binding of one SidCorp Auto store',
        do: 'name the one to watch by `scope.binding`, its binding id; the refusal of a store name alone lists each binding with its environment',
        watch: 'the watch reads the run log of the binding it names, never its twin',
      },
      {
        when: 'a support_actions pattern names a tool or an act',
        do: 'scope it by `scope.kind`: `operation` rows are tool calls, while `message_in` and `reply` rows carry prose that merely mentions a tool',
        watch: 'an unscoped bad pattern trips on a person merely naming the tool',
      },
    ],
    practice: [
      'The patterns are Postgres regular expressions over the logged row text; only rows made after the watch is armed count. A wrong watch is withdrawn or edited by the issue’s holder at `/watches/:watchId`.',
      'A bad pattern reopens the issue itself, citing the rows (a run and step for `workflow_runs`); the expected behaviour records a pass; nothing by the deadline is listed as unwitnessed in the owner’s daily line, with why where the log could not be read, and blocks nothing.',
      '`GET` the same route lists each watch with its outcome and the rows it cites.',
    ],
    example: {
      source: 'workflow_runs',
      criterion: 2,
      scope: { workflow: 'order_sync' },
      expectedPattern: 'synced \\d+ orders',
      badPattern: 'status code 5\\d\\d|timeout',
      deadline: '2027-01-15T00:00:00Z',
    },
    redFlag: 'Holding an issue open for a live week instead of storing the criterion as a watch.',
    family: 'issue-work',
    audience: ['run', 'master'],
    scenarios: [
      'issues held for a live week instead of watched: ISS-1638',
      'a SidCorp Auto workflow’s runs watched with no log pasted: ISS-2283',
      'a preview and a production binding to one store, watched by binding: ISS-2390',
    ],
  },
  'DELETE /api/issues/:id/watches/:watchId': {
    purpose:
      'Withdraws a wrongly written watch, as the run holding the issue: the sweep never reads it again.',
    situations: [
      {
        when: 'a watch tripped on rows that were not the harm, or will, because its pattern or scope was wrong',
        do: 'withdraw it by its watch id, then store a corrected watch scoped by `scope.kind`',
        watch: 'the issue keeps its status: a reopen the watch caused stays on the record',
      },
    ],
    practice: [
      'The issue’s history keeps the withdrawn watch, its outcome and the rows it cited.',
      'Anyone but the issue’s holder is refused WATCH_NOT_HOLDER: claim the issue first by writing its lease.',
    ],
    example: {},
    redFlag: 'Leaving a watch that tripped on prose mentioning a tool to trip again.',
    family: 'issue-work',
    audience: ['run', 'master'],
    scenarios: ['a watch tripped on prose naming a tool: ISS-1536'],
  },
  'PATCH /api/issues/:id/watches/:watchId': {
    purpose: 'Edits an open watch’s patterns, deadline or scope, as the run holding the issue.',
    situations: [
      {
        when: 'an open watch’s pattern, scope or deadline is wrong before it settles',
        do: 'send only the fields to change: expectedPattern, badPattern, deadline, scope',
        watch: 'a settled watch, tripped included, is refused WATCH_SETTLED: withdraw it instead',
      },
    ],
    practice: [
      'The issue’s history keeps the watch as it was and as it is now.',
      'Scope a support_actions watch by `scope.kind`: `operation` rows are tool calls.',
    ],
    example: { badPattern: 'internal error', scope: { kind: 'operation' } },
    redFlag: 'Withdrawing and re-storing a whole watch to change one pattern an open watch takes.',
    family: 'issue-work',
    audience: ['run', 'master'],
    scenarios: ['an open watch with a pattern too wide, edited in place: ISS-1638'],
  },
} satisfies Record<string, CapabilityCardBody>;
