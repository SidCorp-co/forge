// The issue comment card's practice, apart from `affordance-cards.ts` so that file stays under the
// line limit; its body limit is the door's own constant (ISS-2285 c40).

import { COMMENT_BODY_MAX } from '@forge/contracts/comments';

export const COMMENT_PRACTICE = [
  'Name an extra fix under Extra fixes:, or the issue that owns it where it is out of reach.',
  `A body is at most ${COMMENT_BODY_MAX.toLocaleString('en-US')} characters; output too long to read in one is attached whole (POST /api/comments/:commentId/attachments) and the comment names the file and its total count.`,
];
