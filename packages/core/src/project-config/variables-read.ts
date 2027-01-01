import { ENV_MANAGE, type VariableEventView } from '@forge/contracts/variables';
import { db } from '../db/client.js';
import { fingerprintSecret } from '../integrations/index.js';
import { logger } from '../lib/logger.js';
import { requireDeclaredOn } from '../permissions/index.js';
import { declaredSharedById } from './org-secrets-store.js';
import { recordAgentAct } from './tiers.js';
import {
  callerOf,
  decrypted,
  eventOf,
  heldOrRefuse,
  heldValue,
  RUN_DOOR,
  requireVault,
} from './variables-service.js';
import { healFingerprint, insertEvents, listEvents, UNRECORDED } from './variables-store.js';

async function readValueFor(
  projectId: string,
  userId: string,
  id: string,
  act: 'revealed' | 'copied',
  from: string,
) {
  const caller = await callerOf(projectId, userId);
  const what = act === 'copied' ? 'copying a variable' : 'revealing a variable';
  await requireDeclaredOn(
    projectId,
    userId,
    ENV_MANAGE,
    `${what} (a run reads the variables of the environment it targets at ${RUN_DOOR})`,
  );
  requireVault();
  const read = await db.transaction(async (tx) => {
    const shared = await declaredSharedById(projectId, id, tx);
    if (shared) {
      const key = `secret://${shared.scope}/${shared.name}`;
      const value = decrypted({ key }, shared.valueEnc);
      await insertEvents(tx, [
        eventOf(caller, { projectId, key, environment: null }, act, {
          variableId: id,
          newFingerprint: shared.fingerprint,
          detail: { from, shared: { orgSecretId: shared.id } },
        }),
      ]);
      return { id, key, environment: null, value };
    }
    const held = await heldOrRefuse(tx, projectId, id);
    const value = await heldValue(held, tx);
    const fingerprint =
      held.fingerprint === UNRECORDED ? fingerprintSecret(projectId, value) : held.fingerprint;
    if (fingerprint !== held.fingerprint) await healFingerprint(tx, held.id, fingerprint);
    await insertEvents(tx, [
      eventOf(caller, held, act, {
        variableId: held.id,
        newFingerprint: fingerprint,
        detail: { from },
      }),
    ]);
    return { id: held.id, key: held.key, environment: held.environment, value };
  });
  const { id: variableId, key, environment } = read;
  await recordAgentAct({
    projectId,
    agency: caller.agency,
    userId,
    resource: { kind: 'environment', name: environment },
    act: 'read',
    door: act === 'copied' ? 'variables.copy' : 'secret.reveal',
    detail: { [key.startsWith('secret://') ? 'ref' : 'key']: key },
  });
  logger.info(
    {
      projectId,
      variableId,
      key,
      environment,
      act,
      agency: caller.agency,
      credential: caller.tokenId,
    },
    'variable value read',
  );
  return read;
}

/** `from` is where the request came from (its address and client), kept on the audit row beside who and when. */
export const revealVariable = (projectId: string, userId: string, id: string, from: string) =>
  readValueFor(projectId, userId, id, 'revealed', from);

export const copyVariable = (projectId: string, userId: string, id: string, from: string) =>
  readValueFor(projectId, userId, id, 'copied', from);

/** `GET /api/projects/:id/variables/events`: the audit, newest first, with no value in it (BC-2). */
export async function readVariableEvents(
  projectId: string,
  userId: string,
): Promise<{ events: VariableEventView[] }> {
  await requireDeclaredOn(projectId, userId, 'project.read', 'reading the variables audit');
  const rows = await listEvents(projectId, 200);
  return {
    events: rows.map((e) => ({
      id: e.id,
      act: e.act,
      key: e.key,
      environment: e.environment,
      actor: e.actorId,
      credential: e.actorTokenId,
      agency: e.agency === 'human' || e.agency === 'agent' ? e.agency : null,
      oldFingerprint: e.oldFingerprint,
      newFingerprint: e.newFingerprint,
      detail: e.detail,
      at: e.at.toISOString(),
    })),
  };
}
