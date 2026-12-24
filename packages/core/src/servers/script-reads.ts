// A script schedule's declared server reads (ISS-1225 c6): the door a `servers` declaration on a
// schedule runs through. The read is ordered as the schedule's owner, who must hold `servers.read`
// on the project, and only from the set that reads and waits for no approval (status, logs, events,
// and the operator's named read). Anything else is refused by name before a row is written.

import {
  SCRIPT_SERVER_READ_ACTIONS,
  type ScriptServerReadDeclaration,
} from '@forge/contracts/script-sandbox';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverCommands } from '../db/schema-servers.js';
import { effectiveProjectRole } from '../lib/authz.js';
import { holds } from '../permissions/index.js';
import { REPLY_WAIT_MS, repliedRow } from './command-wait.js';
import { orderCommand } from './commands.js';
import { withheldFailure, withheldText } from './report-shapes.js';
import { resolveServer } from './service.js';

export type ScriptServerRead =
  | {
      ok: true;
      server: string;
      action: string;
      /** What the agent reported, read as a log is: never a secret-shaped line. */
      result: string | null;
      finishedAt: string | null;
    }
  | { ok: false; code: 'SCRIPT_SERVER_READ_REFUSED' | 'SCRIPT_SERVER_READ_FAILED'; why: string };

const refused = (why: string): ScriptServerRead => ({
  ok: false,
  code: 'SCRIPT_SERVER_READ_REFUSED',
  why,
});

export async function readServerForScript(
  projectId: string,
  ownerId: string | null,
  read: ScriptServerReadDeclaration,
  waitMs: number = REPLY_WAIT_MS,
): Promise<ScriptServerRead> {
  const at = `${read.action} on ${read.server}`;
  if ((SCRIPT_SERVER_READ_ACTIONS as readonly string[]).indexOf(read.action) < 0) {
    return refused(
      `${at} is not a read a script declares (${SCRIPT_SERVER_READ_ACTIONS.join(', ')} are); a script never writes`,
    );
  }
  if (!ownerId) {
    return refused(
      `${at}: this schedule has no owner to read as: the account that saved it is gone, so an admin saves it again`,
    );
  }
  const access = await effectiveProjectRole(ownerId, projectId);
  if (!(access && holds(access, 'servers.read'))) {
    return refused(
      `${at}: the schedule's owner holds no servers.read on this project, and a script reads as its owner and no wider; a project admin grants it, or saves the schedule as someone who holds it`,
    );
  }
  const found = await resolveServer(projectId, read.server, read.service);
  if (!found.ok) return refused(`${at}: ${found.refusals.map((r) => r.detail).join('; ')}`);
  const offered = found.server.actions.find((a) => a.action === read.action);
  if (!offered) {
    return refused(
      `${at}: ${read.server} is a ${found.server.kind} machine and offers no ${read.action}; it offers ${found.server.actions
        .filter((a) => !a.writes)
        .map((a) => a.action)
        .join(', ')}`,
    );
  }
  // checked before anything is ordered: a read held for an approval would leave a waiting row nobody decides
  if (offered.needsApproval) {
    return refused(
      `${at}: this project's tier policy holds a ${read.action} on ${read.server} for an approval, and a script never asks one; its admin lets reads on this tier run at once, or the read goes through an agent`,
    );
  }
  const ordered = await orderCommand(
    projectId,
    { id: ownerId, agency: 'agent' },
    {
      server: read.server,
      ...(read.service ? { service: read.service } : {}),
      action: read.action,
      params: read.params ?? {},
    },
  );
  if (!ordered.ok) return refused(`${at}: ${ordered.refusals.map((r) => r.detail).join('; ')}`);
  const [queued] = await db
    .select()
    .from(serverCommands)
    .where(eq(serverCommands.id, ordered.command.id));
  if (!queued) throw new Error('an ordered script server read has no row');
  const row = await repliedRow(queued, waitMs);
  if (row.state === 'waiting_approval' || row.state === 'rejected') {
    return refused(
      `${at}: the door held the read as ${row.state} (command ${row.id}), which a script never waits on; it reads at once or not at all`,
    );
  }
  const ctx = { kind: found.server.kind, action: row.action, field: 'result', as: 'log' as const };
  if (row.state === 'succeeded') {
    return {
      ok: true,
      server: row.serverName,
      action: row.action,
      result: row.result === null ? null : withheldText(row.result, ctx),
      finishedAt: row.finishedAt?.toISOString() ?? null,
    };
  }
  const why =
    row.state === 'failed' && row.result !== null
      ? withheldFailure(row.result, ctx)
      : row.state === 'approved' || row.state === 'running'
        ? `the machine's agent did not answer within ${Math.round(waitMs / 1000)}s (command ${row.id} stays ${row.state}); its last heartbeat is on the machine's row`
        : `the command ended ${row.state}`;
  return { ok: false, code: 'SCRIPT_SERVER_READ_FAILED', why: `${at}: ${why}` };
}
