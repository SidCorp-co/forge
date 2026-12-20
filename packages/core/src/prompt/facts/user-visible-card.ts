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
  scenarios: ['a builder marking its own change not user-visible: ISS-1992'],
});
