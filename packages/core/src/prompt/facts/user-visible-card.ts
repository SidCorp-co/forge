// The capability card of the user-visible door (ISS-1992, REQ-137 BC-1), apart from
// `affordance-cards.ts` so that file stays under the line limit.

import { card } from './card-builder.js';

export const USER_VISIBLE_CARD = card('PUT /api/issues/:id/user-visible', 'issues', {
  purpose:
    "Records whether an issue's change is one a user can see, which decides whether a requirement is wanted for it.",
  situations: [
    {
      when: 'You lead or review the work and say whether its change is user-visible',
      do: '`issues/<id>/user-visible -X PUT -d \'{"userVisible":true}\'` (or `false` for a change no user sees, which goes straight to an issue with no requirement)',
      watch:
        'the run that builds the change is refused `USER_VISIBLE_BY_BUILDER`, and a box call that names no declared run `USER_VISIBLE_RUN_UNKNOWN`; send `run` naming your own declared run',
      for: ['master', 'run'],
    },
    {
      when: 'You are the project master and mark an issue from your box',
      do: 'On a parked issue (`needs_info` or `on_hold`), which no run can be declared over, send `run: "master"` from your own session. On any other open issue, a draft included, declare a run over it in a role that does not build (`forge-runner run declare --issue ISS-n --role reviewer`), name that run as `run` in the call, then close the run (`forge-runner run close <run>`).',
      watch:
        '`run: "master"` on an issue that is not parked is refused `USER_VISIBLE_RUN_UNKNOWN`, and a run declared `--role runner` is refused `USER_VISIBLE_BY_BUILDER`',
      for: ['master'],
    },
  ],
  practice: [
    "Mark it only when you lead or review the work, never your own build: whether a requirement is wanted is not the builder's call.",
    'Read where the mark stands against the bar with `GET /api/projects/:id/user-visible-share`.',
  ],
  example: { userVisible: false },
  redFlag:
    'A builder marking its own change not user-visible to skip the requirement: refused USER_VISIBLE_BY_BUILDER.',
  family: 'issue-work',
  audience: ['master', 'run'],
  scenarios: [
    'a builder marking its own change not user-visible: ISS-1992',
    'a master marking an open issue with no run to name: FB-1664',
  ],
});
