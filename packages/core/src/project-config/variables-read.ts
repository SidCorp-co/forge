import { ENV_MANAGE } from '@forge/contracts/variables';
import { db } from '../db/client.js';
import { fingerprintSecret } from '../integrations/index.js';
import { logger } from '../lib/logger.js';
import { requireDeclaredOn } from '../permissions/index.js';
import { declaredSharedById } from './org-secrets-store.js';
import {
  callerOf,
  decrypted,
  eventOf,
  heldOrRefuse,
  heldValue,
  RUN_DOOR,
  refuse,
  requireVault,
} from './variables-service.js';
import { healFingerprint, insertEvents, UNRECORDED } from './variables-store.js';

async function readValueFor(
  projectId: string,
  userId: string,
  id: string,
  act: 'revealed' | 'copied',
  from: string,
) {
  const caller = await callerOf(projectId, userId);
  const what = act === 'copied' ? 'copying a variable' : 'revealing a variable';
  await requireDeclaredOn(projectId, userId, ENV_MANAGE, what);
  if (caller.agency === 'agent') {
    throw refuse(
      'VARIABLE_VALUE_AGENT_REFUSED',
      `an agent credential reads no variable value outside a run, whatever it holds: a run reads the variables of the environment it targets at ${RUN_DOOR}, and the project's master or a declared run reads a secret the project declares for acting at GET /api/projects/${projectId}/acting-secrets/<scope>/<name> (a testing profile's secret at GET /api/jobs/<run id>/testing-profiles/<profile>/secrets). Nothing was answered.`,
    );
  }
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
  logger.info({ projectId, variableId, key, environment, act }, 'variable value read by a person');
  return read;
}

/** `from` is where the request came from (its address and client), kept on the audit row beside who and when. */
export const revealVariable = (projectId: string, userId: string, id: string, from: string) =>
  readValueFor(projectId, userId, id, 'revealed', from);

export const copyVariable = (projectId: string, userId: string, id: string, from: string) =>
  readValueFor(projectId, userId, id, 'copied', from);
