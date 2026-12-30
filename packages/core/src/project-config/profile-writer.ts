// Who writes a testing profile (ISS-2321 c14, FB-1726): project.admin, or outside strict the
// project's master where the profile and every credential it newly names are of a tier its policy
// opens for configuring. Anything past that is refused naming who makes the same call.

import { loadProjectAccess } from '../lib/authz.js';
import { RefusalError } from '../lib/refusal.js';
import { actsAsMaster, permissionRefusal } from '../permissions/index.js';
import { readGateProfile } from './gates.js';
import type { TestingProfile } from './policy-schema.js';
import { adminsSaid } from './secret-merger.js';
import { credentialRefs, readTestingProfile } from './service.js';
import { profileSignInTier, secretSignInTier, signInTierRefusal } from './sign-in-tier.js';

/** The check the parsed document still owes: each credential the master newly names. */
export type ProfileGuard = (profile: TestingProfile) => Promise<void>;

/** Null for a holder of project.admin; for the master, the guard its parsed document passes. */
export async function requireProfileWriter(input: {
  projectId: string;
  profileId: string;
  userId: string;
  agency: 'human' | 'agent';
}): Promise<ProfileGuard | null> {
  const { projectId, profileId } = input;
  const access = await loadProjectAccess(projectId, input.userId);
  const act = `writing testing profile ${profileId}`;
  const denied = permissionRefusal(access, 'project.admin', act);
  if (denied === null) return null;
  const profile = await readGateProfile(projectId);
  const admins = await adminsSaid(projectId);
  if (!actsAsMaster(access, { agency: input.agency, profile })) {
    const why = `Outside strict the project's placed master also writes a profile every environment of which its policy opens for configuring; any other write is made by ${admins}.`;
    throw new RefusalError([{ ...denied, detail: `${denied.detail} ${why}` }], denied.code);
  }
  const same = `this same PUT /api/projects/${projectId}/testing-profiles/${profileId}`;
  const own = signInTierRefusal({
    projectId,
    read: await profileSignInTier(projectId, profileId),
    what: `testing profile \`${profileId}\``,
    none: 'no environment of this project names it as its `testing` profile',
    act,
    grantors: `${admins}, with ${same}`,
  });
  if (own) throw own;
  const held = await readTestingProfile(projectId, profileId);
  const before = new Set(held ? credentialRefs(held.document).map((r) => r.ref) : []);
  return async (document) => {
    const draft = { id: profileId, refs: credentialRefs(document).map((r) => r.ref) };
    for (const ref of draft.refs.filter((r) => !before.has(r))) {
      const beyond = signInTierRefusal({
        projectId,
        read: await secretSignInTier(projectId, ref, draft),
        what: ref,
        none: 'no environment signs in through it',
        act: `naming ${ref} in testing profile ${profileId}`,
        grantors: `${admins}, with ${same}`,
      });
      if (beyond) throw beyond;
    }
  };
}
