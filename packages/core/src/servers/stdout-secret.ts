// An order whose stdout goes straight to a project secret (ISS-2402 c10, FB-1563): the machine
// hands the output back once, core stores it, and the history keeps its exit code, byte length and
// sha8 alone. What else the report said is dropped, since it may repeat the output.

import { createHash } from 'node:crypto';
import type { ServerCommandReport, ServerStdoutSecret } from '@forge/contracts/servers';
import { SUPPORT_OWNER_CREDENTIAL_SCOPE } from '@forge/contracts/support';
import { VARIABLE_SECRET_SCOPE } from '../db/schema-project-variables.js';
import { isRefusal } from '../lib/refusal.js';
import {
  requireSecretWriter,
  writeSecret,
} from '../project-config/index.js';
import { isVaultConfigured } from '../integrations/index.js';
import { stdoutSecretRefusal } from './rules.js';

export type StdoutTarget = ServerStdoutSecret & { project: string };
type Actor = { id: string; agency: 'human' | 'agent' };

export const stdoutTargetOf = (params: Record<string, unknown>): StdoutTarget | null =>
  (params.stdoutTo as StdoutTarget | undefined) ?? null;

const said = (t: StdoutTarget) => `secret://${t.scope}/${t.name} of project ${t.project}`;

/** Why `actor` may not write the target; null when they may. */
async function writeDenied(target: StdoutTarget, actor: Actor): Promise<string | null> {
  if (target.scope === VARIABLE_SECRET_SCOPE || target.scope === SUPPORT_OWNER_CREDENTIAL_SCOPE) {
    return `scope \`${target.scope}\` is written only through its own door`;
  }
  if (!isVaultConfigured()) return 'this core can encrypt no secret';
  try {
    await requireSecretWriter({
      projectId: target.project,
      userId: actor.id,
      agency: actor.agency,
      scope: target.scope,
      name: target.name,
    });
  } catch (err) {
    if (isRefusal(err)) return err.refusals.map((r) => r.detail).join('; ');
    throw err;
  }
  return null;
}

export async function stdoutSecretFault(
  action: string,
  target: StdoutTarget,
  actor: Actor,
) {
  if (action !== 'exec') {
    return stdoutSecretRefusal(`only an exec order sends its stdout to a secret, never ${action}`);
  }
  const denied = await writeDenied(target, actor);
  return denied === null
    ? null
    : stdoutSecretRefusal(`you cannot write ${said(target)}: ${denied}`);
}

/** Store what the machine printed; answers what the history may keep of the report. */
export async function keepStdout(
  target: StdoutTarget,
  actor: Actor,
  report: ServerCommandReport,
): Promise<{ ok: boolean; result: string }> {
  const out = report.stdout;
  const size =
    out === undefined
      ? 'no stdout reported'
      : `${Buffer.byteLength(out)} bytes, sha8 ${createHash('sha256').update(out).digest('hex').slice(0, 8)}`;
  const failed = (why: string) => ({ ok: false, result: `${size}; not stored: ${why}` });
  if (!report.ok) return failed('the command failed');
  if (out === undefined) return failed('the report carried no `stdout`');
  const denied = await writeDenied(target, actor);
  if (denied !== null) return failed(`${said(target)} is no longer writable by the orderer`);
  const written = await writeSecret({
    projectId: target.project,
    scope: target.scope,
    name: target.name,
    value: out,
    actor: { id: actor.id, tokenId: null, agency: actor.agency },
    detail: { via: 'server-command-stdout' },
  });
  if (!written.ok) return failed('the secret refused the value');
  return { ok: true, result: `${size}; stored to secret://${target.scope}/${target.name}` };
}
