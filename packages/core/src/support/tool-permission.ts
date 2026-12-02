// What each action's REST twin under /api/projects/:id/support/session declares: no permission, its
// door admitting only the room's own session under its current turn's token (support/access.ts
// sessionCaller), which every act runs before it reads or writes anything.

import { permissionless } from '../permissions/index.js';

const SESSION_ONLY = permissionless(
  'credential',
  "only the room's own session, under its current turn's token, is admitted (support/access.ts)",
);

export const sessionPermission = (actions: readonly string[]) =>
  ({
    byAction: {
      ...Object.fromEntries(actions.map((a) => [a, SESSION_ONLY])),
      read: permissionless(
        'credential',
        "only the room's own session, under its current turn's token, is admitted (support/access.ts), and the room's grant gates the read",
      ),
      answer_question: permissionless(
        'credential',
        "only the room's own session, under its current turn's token, is admitted (support/access.ts), and only a question handed to that room is answered",
      ),
    },
  }) as const;
