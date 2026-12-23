// The port that blanks every secret a session's jobs were handed out of what the session says.

import { jobsOfSession, scrubSessionSecrets } from './jobs/index.js';

export const scrubSessionOutputWith =
  (
    readBy: (
      sessionId: string,
    ) => Promise<readonly { projectId: string; refs: readonly string[] }[]>,
  ) =>
  async <T>(sessionId: string, data: T): Promise<T> =>
    scrubSessionSecrets(
      { id: sessionId, jobIds: await jobsOfSession(sessionId), read: await readBy(sessionId) },
      data,
    );
