// A person's read of one value, shown (`revealed`) or copied unseen (`copied`): audited with who, when and
// from where, the value never logged (ISS-2135). An environment variable and a project secret held as a
// sensitive value (ISS-2143, REQ-146) are read at this one door, by a holder of env.manage (the admin role).

import { ENV_MANAGE } from '@forge/contracts/variables';
import { db } from '../db/client.js';
import { fingerprintSecret } from '../integrations/index.js';
import { logger } from '../lib/logger.js';
import { requireDeclaredOn } from '../permissions/index.js';
import {
  callerOf,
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
      `an agent credential reads no variable value outside a run, whatever it holds: a run reads the variables of the environment it targets at ${RUN_DOOR}. Nothing was answered.`,
    );
  }
  requireVault();
  const read = await db.transaction(async (tx) => {
    const held = await heldOrRefuse(tx, projectId, id);
    const value = await heldValue(held, tx);
    // a secret moved here before any audit kept its digest gets it now, from the value just read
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
