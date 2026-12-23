// Waiting inside a call for the infra agent's report of a command core queued (ISS-1960, ISS-1847): the
// broker relay and the typed data reads answer their caller with the outcome, and a command still
// unanswered at the end of the wait stays on the history, read there.

import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverCommands } from '../db/schema-servers.js';

type Row = typeof serverCommands.$inferSelect;

/** How long a call waits for the agent's reply before it answers as still waiting. */
export const REPLY_WAIT_MS = 45_000;
const POLL_MS = 400;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The queued row once it leaves `approved` and `running`, or as it stands when `waitMs` has passed. */
export async function repliedRow(queued: Row, waitMs: number): Promise<Row> {
  const deadline = Date.now() + waitMs;
  let current = queued;
  while (current.state === 'approved' || current.state === 'running') {
    if (Date.now() >= deadline) break;
    await sleep(POLL_MS);
    const [again] = await db.select().from(serverCommands).where(eq(serverCommands.id, queued.id));
    if (again) current = again;
  }
  return current;
}
