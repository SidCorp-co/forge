// What Forge holds for one project that an agent may use without asking a person (ISS-1693): the test
// accounts its testing profiles name, the test-scope secrets stored beside them, the environments its
// document declares, and the Forge Box modes its bound devices serve. Read live, never written, and
// holding no value: a name, a role and a place, so the same read can stand in a prompt.

import { BOX_MODES, type BoxMode } from '@forge/contracts/boxes';
import type { StoreTrackState } from '@forge/contracts/store-tracks';
import { modeReportOf, projectBoxDevices } from '../devices/index.js';
import {
  environmentsOf,
  listSecretNames,
  listTestingProfiles,
  listVariables,
  readProjectDocument,
} from '../project-config/index.js';
import { capabilityPorts } from './ports.js';

/** The secret scope a person stores a testing account's credential under. */
export const TEST_SECRET_SCOPE = 'test';

export interface HeldAccount {
  /** The testing profile that names it. */
  profile: string;
  actor: string;
  role: string;
  /** The environments whose `testing` names that profile. */
  environments: string[];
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

export interface Holdings {
  /** Live intake keys (scope `report`, ISS-1975): the grant a live check of a client app's report intake needs. */
  intakeKeys: HeldIntakeKey[];
  accounts: HeldAccount[];
  /** Test-scope secrets by name that no testing profile's actor or service names. */
  strayTestSecrets: string[];
  /** Every other stored secret, by `scope/name`: held, never readable here. */
  secrets: string[];
  variables: HeldVariable[];
  environments: HeldEnvironment[];
  boxes: HeldBoxMode[];
  storeTracks: StoreTrackState[];
}

export const NO_HOLDINGS: Holdings = {
  intakeKeys: [],
  accounts: [],
  strayTestSecrets: [],
  secrets: [],
  variables: [],
  environments: [],
  boxes: [],
  storeTracks: [],
};

export async function readHoldings(projectId: string): Promise<Holdings> {
  const [document, profiles, stored, devices, intakeKeys, variableRows, storeTracks] =
    await Promise.all([
      readProjectDocument(projectId),
      listTestingProfiles(projectId),
      listSecretNames(projectId),
      projectBoxDevices(projectId),
      capabilityPorts().liveIntakeKeysOf(projectId),
      listVariables(projectId),
      capabilityPorts().storeTracksOf(projectId),
    ]);
  const environments = document ? environmentsOf(document.document) : [];
  const valued = new Set(stored.map((s) => s.ref));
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
  for (const s of stored) {
    if (s.scope === TEST_SECRET_SCOPE) {
      if (!named.has(s.ref)) strayTestSecrets.push(s.name);
    } else secrets.push(`${s.scope}/${s.name}`);
  }
  return {
    intakeKeys,
    accounts,
    strayTestSecrets,
    secrets,
    variables: variableRows
      .filter((v) => v.type === 'secret')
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
  };
}
