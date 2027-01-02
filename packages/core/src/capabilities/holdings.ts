// What Forge holds for one project that an agent may use without asking a person (ISS-1693): the test
// accounts its testing profiles name, the test-scope secrets stored beside them, the environments its
// document declares, and the Forge Box modes its bound devices serve. Read live, never written, and
// holding no value: a name, a role and a place, so the same read can stand in a prompt.

import type { ActingSecretReader } from '@forge/contracts/acting-secrets';
import { BOX_MODES, type BoxMode } from '@forge/contracts/boxes';
import { parseSecretRef, secretRefOf, TEST_SECRET_SCOPE } from '@forge/contracts/project-config';
import type { BoxLogin, ProjectHolder } from '@forge/contracts/project-holders';
import type { StoreTrackState } from '@forge/contracts/store-tracks';
import { modeReportOf, projectBoxDevices } from '../devices/index.js';
import { readSourceAccess, type SourceAccess } from '../integrations/source-host/index.js';
import {
  actingDeclarations,
  declaredSharedSecrets,
  environmentsOf,
  isBareSecret,
  listSecretNames,
  listTestingProfiles,
  listVariables,
  masterSetsSignIn,
  readProjectDocument,
  readProjectSecrets,
  type SecretAt,
  signInStandings,
} from '../project-config/index.js';
import { capabilityPorts } from './ports.js';

export interface HeldAccount {
  profile: string;
  actor: string;
  role: string;
  /** The environments whose `testing` names that profile. */
  environments: string[];
  needsOrigin?: true;
  lacksSignIn?: true;
  /** Where its secret is, when it names no sign-in address and so cannot sign in yet (ISS-2095 c60). */
  unaddressed: SecretAt | null;
}

export interface HeldEnvironment {
  name: string;
  tier: string;
  url: string | null;
  testing: string | null;
}

export interface HeldBoxMode {
  mode: BoxMode;
  /** Bound devices whose last report says they serve the mode, and how many of them are online. */
  devices: number;
  online: number;
}

export interface HeldVariable {
  key: string;
  environment: string | null;
}

/** A report-scope intake key the project minted that still admits a report: named, never its secret. */
export interface HeldIntakeKey {
  product: string;
  prefix: string;
}

export interface SecretRoute {
  acting: ActingSecretReader[] | null;
  profiles: string[];
}

export interface Holdings {
  /** Live intake keys (scope `report`, ISS-1975): the grant a live check of a client app's report intake needs. */
  intakeKeys: HeldIntakeKey[];
  accounts: HeldAccount[];
  /** Test-scope secrets by name that no testing profile's actor or service names. */
  strayTestSecrets: string[];
  /** Every other stored secret, by `scope/name`: held, never readable here. */
  secrets: string[];
  secretRoutes: Record<string, SecretRoute>;
  variables: HeldVariable[];
  environments: HeldEnvironment[];
  boxes: HeldBoxMode[];
  storeTracks: StoreTrackState[];
  source?: SourceAccess | null;
  holders?: ProjectHolder[];
  boxLogins?: BoxLogin[];
}

export const NO_HOLDINGS: Holdings = {
  intakeKeys: [],
  accounts: [],
  strayTestSecrets: [],
  secrets: [],
  secretRoutes: {},
  variables: [],
  environments: [],
  boxes: [],
  storeTracks: [],
};

function wantsOrigin(
  standing: { usable: boolean | null; checks: readonly { says?: string | null }[] } | undefined,
): boolean {
  return (
    standing?.usable === false &&
    standing.checks.some((c) => (c.says ?? '').includes('signInOrigin'))
  );
}

export async function readHoldings(projectId: string): Promise<Holdings> {
  const [
    document,
    profiles,
    stored,
    devices,
    intakeKeys,
    variableRows,
    storeTracks,
    acting,
    source,
    sharedSets,
  ] = await Promise.all([
    readProjectDocument(projectId),
    listTestingProfiles(projectId),
    listSecretNames(projectId),
    projectBoxDevices(projectId),
    capabilityPorts().liveIntakeKeysOf(projectId),
    listVariables(projectId),
    capabilityPorts().storeTracksOf(projectId),
    actingDeclarations(projectId),
    readSourceAccess(projectId),
    declaredSharedSecrets(projectId),
  ]);
  const environments = document ? environmentsOf(document.document) : [];
  const standings = await signInStandings(projectId, profiles);
  const valued = new Set([
    ...stored.map((s) => s.ref),
    ...sharedSets.map((s) => secretRefOf(s.scope, s.name)),
  ]);
  const unaddressed = await unaddressedOf(
    projectId,
    profiles.flatMap((p) =>
      Object.values(p.document.actors)
        .map((a) => a.credential)
        .filter((ref) => valued.has(ref)),
    ),
  );
  const signInLess = (a: { credential: string; signIn?: unknown }) =>
    !a.signIn && valued.has(a.credential);
  const bare = await bareOf(
    projectId,
    profiles.flatMap((p) =>
      Object.values(p.document.actors)
        .filter(signInLess)
        .map((a) => a.credential),
    ),
  );
  const accounts: HeldAccount[] = profiles.flatMap((p) =>
    Object.entries(p.document.actors)
      .filter(([, a]) => valued.has(a.credential))
      .map(([actor, a]) => ({
        profile: p.profileId,
        actor,
        role: a.role,
        environments: environments
          .filter((e) => e.declaration.testing === p.profileId)
          .map((e) => e.name),
        unaddressed: unaddressed.get(a.credential) ?? null,
        ...(signInLess(a) && bare.has(a.credential) && { lacksSignIn: true as const }),
        ...(wantsOrigin(standings.get(p.profileId)?.actors[actor]) && {
          needsOrigin: true as const,
        }),
      })),
  );
  const named = new Set<string>(
    profiles.flatMap((p) => [
      ...Object.values(p.document.actors).map((a) => a.credential),
      ...Object.values(p.document.services).map((s) => s.credential),
    ]),
  );
  const strayTestSecrets: string[] = [];
  const secrets: string[] = [];
  const secretRoutes: Record<string, SecretRoute> = {};
  for (const s of stored) {
    if (s.scope === TEST_SECRET_SCOPE) {
      if (!named.has(s.ref)) strayTestSecrets.push(s.name);
      continue;
    }
    const key = `${s.scope}/${s.name}`;
    secrets.push(key);
    secretRoutes[key] = {
      acting: acting.find((d) => d.secret === s.ref)?.readers ?? null,
      profiles: profiles
        .filter((p) =>
          [...Object.values(p.document.actors), ...Object.values(p.document.services)].some(
            (c) => c.credential === s.ref,
          ),
        )
        .map((p) => p.profileId),
    };
  }
  return {
    intakeKeys,
    accounts,
    strayTestSecrets,
    secrets,
    secretRoutes,
    variables: variableRows
      .filter((v) => v.secret)
      .map((v) => ({ key: v.key, environment: v.environment })),
    environments: environments.map((e) => ({
      name: e.name,
      tier: e.declaration.tier,
      url: e.declaration.url ?? null,
      testing: e.declaration.testing ?? null,
    })),
    boxes: BOX_MODES.map((mode) => {
      const serving = devices.filter((d) => modeReportOf(d.health, mode)?.serves === true);
      return { mode, devices: serving.length, online: serving.filter((d) => d.online).length };
    }).filter((b) => b.devices > 0),
    storeTracks,
    source,
    holders: document?.document.holders ?? [],
    boxLogins: (document?.document.boxLogins ?? []).map(
      ({ environment, name, role, box, path }) => ({
        environment,
        name,
        role,
        box,
        path,
      }),
    ),
  };
}

export function namesNoSignInAddress(value: string): boolean {
  let o: unknown;
  try {
    o = JSON.parse(value);
  } catch {
    return false;
  }
  if (o === null || typeof o !== 'object' || Array.isArray(o)) return false;
  const { password, loginRoute, loginUrl } = o as Record<string, unknown>;
  if (typeof password !== 'string' || password === '') return false;
  if (typeof loginRoute === 'string' && loginRoute.trim() !== '') return false;
  if (typeof loginUrl !== 'string') return true;
  const raw = loginUrl.trim();
  let path: string | null = raw.startsWith('/') ? raw : null;
  if (path === null) {
    try {
      path = new URL(raw).pathname;
    } catch {
      path = null;
    }
  }
  return !(path !== null && path.length > 1 && !path.startsWith('//'));
}

async function bareOf(projectId: string, refs: string[]): Promise<Set<string>> {
  const unique = [...new Set(refs)];
  if (unique.length === 0) return new Set();
  const reads = await Promise.all(unique.map((ref) => readProjectSecrets(projectId, [ref])));
  return new Set(
    reads
      .flatMap((r) => (r.ok ? [...r.values] : []))
      .flatMap(([ref, v]) => (isBareSecret(v) ? [ref] : [])),
  );
}

async function unaddressedOf(projectId: string, refs: string[]): Promise<Map<string, SecretAt>> {
  const out = new Map<string, SecretAt>();
  const unique = [...new Set(refs)];
  if (unique.length === 0) return out;
  const reads = await Promise.all(unique.map((ref) => readProjectSecrets(projectId, [ref])));
  for (const read of reads) {
    if (!read.ok) continue;
    for (const [ref, value] of read.values) {
      const place = parseSecretRef(ref);
      if (!place || !namesNoSignInAddress(value)) continue;
      const master = await masterSetsSignIn(projectId, place.scope, place.name);
      out.set(ref, { projectId, ...place, ...(master ? {} : { adminOnly: true as const }) });
    }
  }
  return out;
}
