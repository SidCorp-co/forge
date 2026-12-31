// Who merges into a stored secret (ISS-2095 c63, FB-1818): project.admin, or the master on a test-scope sign-in.

import { secretRefOf, TEST_SECRET_SCOPE } from '@forge/contracts/project-config';
import { currentPatScope } from '../credentials/pat-scope.js';
import { loadProjectAccess } from '../lib/authz.js';
import { type Refusal, RefusalError } from '../lib/refusal.js';
import { actsAsMaster, holderNames, permissionRefusal } from '../permissions/index.js';
import { SIGN_IN_KEYS } from './actor-sign-in.js';
import { readGateProfile } from './gates.js';
import { environmentsOf } from './promotion-path.js';
import { credentialRefs, listTestingProfiles, readProjectConfig } from './service.js';

export const MASTER_MERGE_KEYS = ['loginRoute', ...SIGN_IN_KEYS] as const;

const ADMIN = 'project.admin';

export async function adminsSaid(projectId: string): Promise<string> {
  const names = await holderNames(ADMIN, projectId);
  return names.length > 0
    ? `a project admin (${ADMIN}, held here by ${names.join(', ')})`
    : `a project admin (${ADMIN}, which nobody on this project holds yet; an org owner or admin grants it)`;
}

const refusal = (code: Refusal['code'], path: string, detail: string): RefusalError =>
  new RefusalError([{ code, path, detail }], code);

function originOf(at: string): string | null {
  try {
    return new URL(at).origin;
  } catch {
    return null;
  }
}

async function declaredOrigins(projectId: string): Promise<string[]> {
  const held = await readProjectConfig(projectId);
  const origins = (held ? environmentsOf(held.document) : []).flatMap(({ declaration }) =>
    [declaration.url, ...Object.values(declaration.services ?? {})].flatMap((at) => {
      const origin = at ? originOf(at) : null;
      return origin ? [origin] : [];
    }),
  );
  return [...new Set(origins)].sort();
}

/** The use that keeps `ref`'s sign-in an admin's (acting, or production's sign-in), whatever its scope. */
async function useBeyondTest(projectId: string, ref: string): Promise<string | null> {
  const document = (await readProjectConfig(projectId))?.document;
  if (document?.actingSecrets?.some((a) => a.secret === ref)) {
    return 'the project declares it an acting secret (`actingSecrets`)';
  }
  const production = new Set(
    (document ? environmentsOf(document) : [])
      .filter((e) => e.declaration.tier === 'production' && e.declaration.testing)
      .map((e) => e.declaration.testing as string),
  );
  if (production.size === 0) return null;
  const naming = (await listTestingProfiles(projectId)).filter(
    (p) => production.has(p.profileId) && credentialRefs(p.document).some((r) => r.ref === ref),
  );
  return naming.length > 0
    ? `a production environment signs in with it (testing profile ${naming.map((p) => `\`${p.profileId}\``).join(', ')})`
    : null;
}

/** Whether the project's master may set this secret's sign-in fields, as `requireSecretMerger` rules. */
export async function masterSetsSignIn(projectId: string, scope: string, name: string) {
  if (scope !== TEST_SECRET_SCOPE || (await readGateProfile(projectId)) === 'strict') return false;
  return (await useBeyondTest(projectId, secretRefOf(scope, name))) === null;
}

function routeOrigin(route: unknown): string | null {
  if (typeof route !== 'string') return null;
  const rest = route.replace(/^POST\s+/, '');
  return rest.startsWith('/') ? null : originOf(rest);
}

export type MergeLane = 'admin' | 'master';

export async function requireSecretMerger(input: {
  projectId: string;
  userId: string;
  agency: 'human' | 'agent';
  scope: string;
  name: string;
  set: Record<string, unknown>;
}): Promise<MergeLane> {
  const { projectId, scope, name, set } = input;
  const ref = secretRefOf(scope, name);
  const access = await loadProjectAccess(projectId, input.userId);
  const act = `merging into ${ref}`;
  const denied = permissionRefusal(access, ADMIN, act);
  if (denied === null) return 'admin';
  const profile = await readGateProfile(projectId);
  if (!actsAsMaster(access, { agency: input.agency, profile })) {
    const seat = currentPatScope()?.seat;
    const why = `Outside strict, the project's placed master also sets a sign-in's ${MASTER_MERGE_KEYS.join(', ')} on a \`${TEST_SECRET_SCOPE}\`-scope secret${seat && seat.kind !== 'master' ? `, and this is ${seat.what}` : ''}; any other merge is made by ${await adminsSaid(projectId)}.`;
    throw new RefusalError([{ ...denied, detail: `${denied.detail} ${why}` }], denied.code);
  }
  if (scope !== TEST_SECRET_SCOPE) {
    throw refusal(
      'SECRET_SIGN_IN_SCOPE_NOT_TEST',
      '/scope',
      `${ref} is in scope \`${scope}\`, not \`${TEST_SECRET_SCOPE}\`: the project's master sets sign-in fields on a test account's secret (secret://${TEST_SECRET_SCOPE}/<name>) alone, and this one is set by ${await adminsSaid(projectId)}. Ask them to make this same call; nothing was written.`,
    );
  }
  const use = await useBeyondTest(projectId, ref);
  if (use !== null) {
    throw refusal(
      'SECRET_SIGN_IN_USE_NOT_TEST',
      '/name',
      `${ref} is stored under \`${TEST_SECRET_SCOPE}\`, and ${use}: the project's master sets sign-in fields on a test account alone, and this one is set by ${await adminsSaid(projectId)}. Ask them to make this same call; nothing was written.`,
    );
  }
  const beyond = Object.keys(set).filter(
    (k) => !(MASTER_MERGE_KEYS as readonly string[]).includes(k),
  );
  if (beyond.length > 0) {
    throw refusal(
      'SECRET_MERGE_KEY_NOT_MASTERS',
      `/set/${beyond[0]}`,
      `the project's master sets ${MASTER_MERGE_KEYS.map((k) => `\`${k}\``).join(', ')} on ${ref} and no other key: ${beyond.map((k) => `\`${k}\``).join(', ')} ${beyond.length === 1 ? 'is' : 'are'} for ${await adminsSaid(projectId)}, and the account and password are changed only by their PUT of the whole value. Nothing was written.`,
    );
  }
  const origin = routeOrigin(set.loginRoute);
  if (origin !== null) {
    const declared = await declaredOrigins(projectId);
    if (!declared.includes(origin)) {
      throw refusal(
        'SECRET_LOGIN_ROUTE_ORIGIN_UNDECLARED',
        '/set/loginRoute',
        `\`loginRoute\` signs in at ${origin}, which no environment of this project declares (it declares ${declared.join(', ') || 'none'}), and the project's master sends a test account's password only to the project's own deployments: name a \`/path\` or a URL on a declared origin, or ask ${await adminsSaid(projectId)}. Nothing was written.`,
      );
    }
  }
  return 'master';
}
