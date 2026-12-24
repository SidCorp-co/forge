// A person's read of one variable value, shown (`revealed`) or copied unseen (`copied`): audited, the value never logged (ISS-2135).

import { ENV_MANAGE } from '@forge/contracts/variables';
import { db } from '../db/client.js';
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
import { insertEvents } from './variables-store.js';

async function readValueFor(
  projectId: string,
  userId: string,
  id: string,
  act: 'revealed' | 'copied',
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
    await insertEvents(tx, [
      eventOf(caller, held, act, { variableId: held.id, newFingerprint: held.fingerprint }),
    ]);
    return { id: held.id, key: held.key, environment: held.environment, value };
  });
  const { id: variableId, key, environment } = read;
  logger.info({ projectId, variableId, key, environment, act }, 'variable value read by a person');
  return read;
}

export const revealVariable = (projectId: string, userId: string, id: string) =>
  readValueFor(projectId, userId, id, 'revealed');

export const copyVariable = (projectId: string, userId: string, id: string) =>
  readValueFor(projectId, userId, id, 'copied');
