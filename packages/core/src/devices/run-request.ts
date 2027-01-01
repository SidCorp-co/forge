import type { RunRequest } from '@forge/contracts/agent-sessions';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsOf } from '../db/raw-sql.js';
import { RefusalError } from '../lib/refusal.js';
import { requirementSubject } from './run-requirement.js';

/** A run over a room request (ISS-2396 c6) carries a deliverable no issue does, such as a mockup. */
export async function requestSubject(args: {
  projectId: string;
  issueKeys: string[];
  requirement?: string;
  requirements?: string[];
  request?: string;
  runName?: string;
}): Promise<RunRequest | null> {
  if (args.request === undefined) return null;
  const asked = args.request.trim();
  const other =
    args.issueKeys.length + (args.requirements?.length ?? 0) + (args.requirement ? 1 : 0);
  if (other > 0) {
    throw refused(
      'RUN_REQUEST_MISDECLARED',
      '/request',
      `a run over room request ${asked} takes no issue and no requirement beside it; code still goes through an issue, declared as a run of its own. Nothing was recorded`,
    );
  }
  if (args.runName === undefined) {
    throw refused(
      'RUN_REQUEST_MISDECLARED',
      '/runName',
      `a run over room request ${asked} carries no issue title to read by, so it names what it delivers in a few plain words (\`--name\`). Nothing was recorded`,
    );
  }
  const [found] = rowsOf<{ id: string; message_id: string | null; rid: string; thread: string }>(
    await db.execute(sql`
      SELECT a.id::text AS id, a.external_id AS message_id, r.rid, a.thread
        FROM support_actions a
        JOIN support_rooms r ON r.id = a.room_id
       WHERE a.kind = 'message_in'
         AND (a.id::text = ${asked} OR a.external_id = ${asked})
         AND (a.project_id = ${args.projectId}
              OR a.output -> 'voiced' -> 'projects' @> to_jsonb(${args.projectId}::text))
       ORDER BY a.created_at DESC
       LIMIT 1`),
  );
  if (!found) {
    throw refused(
      'RUN_REQUEST_UNKNOWN',
      '/request',
      `this project holds no room request ${asked}: name the heard message by the id the owed read lists it under (\`id\`) or by its chat message id, of a message in this project's rooms or placed on it. Nothing was recorded`,
    );
  }
  return { id: found.id, messageId: found.message_id, rid: found.rid, thread: found.thread };
}

function refused(code: string, path: string, detail: string): RefusalError {
  return new RefusalError([{ code, path, detail }], 'RUN_SESSION_REFUSED');
}

export async function runSubject(
  args: Parameters<typeof requestSubject>[0] & { role?: string },
): Promise<{ request: RunRequest | null; requirements: string[] }> {
  const request = await requestSubject(args);
  return { request, requirements: await requirementSubject(args) };
}
