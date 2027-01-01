// ISS-2321 c14: project.admin, or outside strict the master where every tier it touches opens configuring.

import { loadProjectAccess } from '../lib/authz.js';
import { RefusalError } from '../lib/refusal.js';
import { actsAsMaster, permissionRefusal } from '../permissions/index.js';
import { readGateProfile } from './gates.js';
import type { TestingProfile } from './policy-schema.js';
import { adminsSaid } from './secret-merger.js';
import { credentialRefs, readTestingProfile } from './service.js';
import { admitSignInAct, profileSignInTier, secretSignInTier } from './sign-in-tier.js';

export type ProfileGuard = (profile: TestingProfile) => Promise<void>;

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
  const resource = { kind: 'testing-profile', name: profileId };
  if (denied === null) {
    if (input.agency === 'agent') {
      await admitSignInAct({
        projectId,
        read: { ...(await profileSignInTier(projectId, profileId)), reach: 'allow' },
        what: `testing profile \`${profileId}\``,
        none: '',
        act,
        grantors: '',
        agency: 'agent',
        door: 'testing-profile.write',
        resource,
      });
    }
    return null;
  }
  const profile = await readGateProfile(projectId);
  const admins = await adminsSaid(projectId);
  if (!actsAsMaster(access, { agency: input.agency, profile })) {
    const why = `Outside strict the project's placed master also writes a profile every environment of which its policy opens for configuring; any other write is made by ${admins}.`;
    throw new RefusalError([{ ...denied, detail: `${denied.detail} ${why}` }], denied.code);
  }
  const same = `this same PUT /api/projects/${projectId}/testing-profiles/${profileId}`;
  await admitSignInAct({
    projectId,
    read: await profileSignInTier(projectId, profileId),
    what: `testing profile \`${profileId}\``,
    none: 'no environment of this project names it as its `testing` profile',
    act,
    grantors: `${admins}, with ${same}`,
    agency: input.agency,
    door: 'testing-profile.write',
    resource,
  });
  const held = await readTestingProfile(projectId, profileId);
  const before = new Set(held ? credentialRefs(held.document).map((r) => r.ref) : []);
  return async (document) => {
    const draft = { id: profileId, refs: credentialRefs(document).map((r) => r.ref) };
    for (const ref of draft.refs.filter((r) => !before.has(r))) {
      await admitSignInAct({
        projectId,
        read: await secretSignInTier(projectId, ref, draft),
        what: ref,
        none: 'no environment signs in through it',
        act: `naming ${ref} in testing profile ${profileId}`,
        grantors: `${admins}, with ${same}`,
        agency: input.agency,
        door: 'testing-profile.names-secret',
        resource,
        ref,
      });
    }
  };
}
