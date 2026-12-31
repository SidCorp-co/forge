// The port that blanks every secret a session's jobs were handed, and every sensitive value of its project, out of what the session says.

import { eq } from 'drizzle-orm';
import { db } from './db/client.js';
import { agentSessions } from './db/schema.js';
import { jobsOfSession, scrubSessionSecrets } from './jobs/index.js';
import { maskSensitive } from './lib/sensitive-mask.js';

export const scrubSessionOutputWith =
  (
    readBy: (
      sessionId: string,
    ) => Promise<readonly { projectId: string; refs: readonly string[] }[]>,
  ) =>
  async <T>(sessionId: string, data: T): Promise<T> => {
    const scrubbed = await scrubSessionSecrets(
      { id: sessionId, jobIds: await jobsOfSession(sessionId), read: await readBy(sessionId) },
      data,
    );
    const [session] = await db
      .select({ projectId: agentSessions.projectId })
      .from(agentSessions)
      .where(eq(agentSessions.id, sessionId))
      .limit(1);
    return session ? maskSensitive(session.projectId, scrubbed) : scrubbed;
  };
