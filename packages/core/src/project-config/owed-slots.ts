// ISS-2095 c62: a testing slot declared before its value is owed, never held, until a value is written.
import { parseSecretRef, secretRefOf } from '@forge/contracts/project-config';
import { namedSecretWriteDoor } from './named-secret-door.js';
import { declaredSharedSecrets } from './org-secrets-store.js';
import type { TestingProfile } from './policy-schema.js';
import { type ConfigWarning, TESTING_SECRET_OWED } from './production-gap.js';
import type { ActorStanding, ProfileStanding } from './sign-in-standing.js';
import { drizzleConfigStore } from './store.js';

export async function owedRefs(projectId: string, refs: readonly string[]): Promise<Set<string>> {
  const secrets = refs.filter((ref) => parseSecretRef(ref) !== null);
  if (secrets.length === 0) return new Set();
  const stored = [
    ...(await drizzleConfigStore.listSecretNames(projectId)),
    ...(await declaredSharedSecrets(projectId)),
  ];
  const held = new Set(stored.map((s) => secretRefOf(s.scope, s.name)));
  return new Set(secrets.filter((ref) => !held.has(ref)));
}

export async function owedWarnings(
  projectId: string,
  refs: readonly { path: string; ref: string }[],
): Promise<ConfigWarning[]> {
  const owed = await owedRefs(
    projectId,
    refs.map((r) => r.ref),
  );
  return refs
    .filter((r) => owed.has(r.ref))
    .map(({ path, ref }) => ({
      code: TESTING_SECRET_OWED,
      path,
      detail: `${ref} holds no value yet, so this slot is owed: never held, and read as missing, until its first value is written. The master asks for it with POST /api/projects/${projectId}/support/master-secret-links (kind testing); a person writes it with ${namedSecretWriteDoor(projectId, ref)}.`,
    }));
}

const owedSays = (ref: string) =>
  `owed: no value is stored at ${ref} yet; the master's secret link asks for its first value`;

type Owing<T> = T & { owed: boolean };

export interface OwedStanding {
  actors: Record<string, Owing<ActorStanding>>;
  services: Record<string, Owing<ProfileStanding['services'][string]>>;
}

export async function withOwed(
  projectId: string,
  profiles: readonly { profileId: string; document: TestingProfile }[],
  standings: Map<string, ProfileStanding>,
): Promise<Map<string, OwedStanding>> {
  const owed = await owedRefs(
    projectId,
    profiles.flatMap((p) => [
      ...Object.values(p.document.actors).map((a) => a.credential),
      ...Object.values(p.document.services).map((s) => s.credential),
    ]),
  );
  const actor = (s: ActorStanding): Owing<ActorStanding> =>
    owed.has(s.credential)
      ? {
          ...s,
          owed: true,
          usable: null,
          checkedAt: null,
          checks: [],
          says: owedSays(s.credential),
        }
      : { ...s, owed: false };
  const out = new Map<string, OwedStanding>();
  for (const [profileId, { actors, services }] of standings) {
    out.set(profileId, {
      actors: Object.fromEntries(Object.entries(actors).map(([k, s]) => [k, actor(s)])),
      services: Object.fromEntries(
        Object.entries(services).map(([k, s]) => [
          k,
          owed.has(s.credential)
            ? { ...s, owed: true, says: owedSays(s.credential) }
            : { ...s, owed: false },
        ]),
      ),
    });
  }
  return out;
}
