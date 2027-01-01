// ISS-2321 c14, ISS-2095 c9, c63: the master stores only a NEW testing secret; a stored value stays an admin's.

import { secretRefOf } from '@forge/contracts/project-config';
import { loadProjectAccess } from '../lib/authz.js';
import { RefusalError } from '../lib/refusal.js';
import { actsAsMaster, permissionRefusal } from '../permissions/index.js';
import { readGateProfile } from './gates.js';
import { namedSecretMergeDoor, namedSecretWriteDoor } from './named-secret-door.js';
import { adminsSaid } from './secret-merger.js';
import { readProjectConfig } from './service.js';
import { secretSignInTier, signInTierRefusal } from './sign-in-tier.js';
import { drizzleConfigStore } from './store.js';

const ADMIN = 'project.admin';

export async function requireSecretWriter(input: {
  projectId: string;
  userId: string;
  agency: 'human' | 'agent';
  scope: string;
  name: string;
  /** The stored entry's id, where the write changes one. */
  variable?: string;
}): Promise<'admin' | 'master'> {
  const { projectId, scope, name } = input;
  const ref = secretRefOf(scope, name);
  const access = await loadProjectAccess(projectId, input.userId);
  const act = `writing ${ref}`;
  const denied = permissionRefusal(access, ADMIN, act);
  const admins = await adminsSaid(projectId);
  const same = `this same ${namedSecretWriteDoor(projectId, ref, input.variable)}`;
  const tierRefusal = async () =>
    signInTierRefusal({
      projectId,
      read: await secretSignInTier(projectId, ref),
      what: ref,
      none: `no environment's testing profile names it (name it as an actor's credential in the profile of the environment it signs in to first: PUT /api/projects/${projectId}/testing-profiles/<profile>)`,
      act,
      grantors: `${admins}, a person, with ${same}`,
    });
  if (denied === null) {
    if (input.agency !== 'agent') return 'admin';
    const tier = await tierRefusal();
    if (tier) throw tier;
    return 'admin';
  }
  const refuse = (why: string): never => {
    throw new RefusalError([{ ...denied, detail: `${denied.detail} ${why}` }], denied.code);
  };
  if (!actsAsMaster(access, { agency: input.agency, profile: await readGateProfile(projectId) })) {
    refuse(
      `Outside strict the project's placed master also stores a new testing secret its environments' tier opens; any other write is made by ${admins} with ${same}.`,
    );
  }
  const held = await drizzleConfigStore.secretValues(projectId, [ref]);
  if (held.has(ref)) {
    refuse(
      `${ref} is already stored, and the project's master changes no stored value: it sets only the sign-in fields of a test account's secret (${namedSecretMergeDoor(projectId, ref, input.variable)} with { set: { loginRoute, loginBody, tokenPath } }), and a new value is written by ${admins} with ${same}. Nothing was written.`,
    );
  }
  const document = (await readProjectConfig(projectId))?.document;
  if (document?.actingSecrets?.some((a) => a.secret === ref)) {
    refuse(
      `${ref} is declared an acting secret (\`actingSecrets\`), not a test account's, so it is written by ${admins} with ${same}. Nothing was written.`,
    );
  }
  const tier = await tierRefusal();
  if (tier) throw tier;
  return 'master';
}
