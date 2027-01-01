// The owner's word that declares a testing profile and attaches it to an environment, production
// included, made from his room as him (ISS-2413 c6, FB-1912): orvio's owner ordered a shop-owner test
// account at 06:06Z, and the profile it needed had no door from chat, so he was sent to a page. The
// profile goes through its own door (`project-config/service.ts:writeTestingProfile`, guarded by
// `profile-writer.ts:requireProfileWriter`) and the environment's `testing` through the document's, as
// him: his own account's project.admin decides, and either door's refusal is passed on by its code.

import { SCHEMA_BASE } from '@forge/contracts/project-config';
import type { SupportForgeActRequest } from '@forge/contracts/support-channel';
import { actorFor, permissionRefusalFor, projectResource } from '../permissions/index.js';
import {
  readProjectDocument,
  readTestingProfile,
  requireProfileWriter,
  writeProjectConfig,
  writeTestingProfile,
} from '../project-config/index.js';
import type { OpsOutcome } from './ops-types.js';
import { no } from './outcome.js';

type Made = OpsOutcome<{ key: string; recorded: string }>;

type Refusals = readonly { code: string; path: string; detail: string }[];

const refusedBy = (refusals: Refusals, lead = ''): Made => ({
  ok: false,
  refusals: refusals.map((r) => ({ ...r, detail: `${lead}${r.detail} Nothing more was done` })),
});

/** Declare testing profile `input.item` as he said, then make it the `testing` of the environment he named. */
export async function declareTestingProfileAsOwner(
  input: SupportForgeActRequest,
  at: { projectId: string; userId: string },
  reason: string | undefined,
): Promise<Made> {
  const testing = input.testing;
  if (!testing) throw new Error('owner-testing-profile-act: reached its write with no testing');
  const denied = await permissionRefusalFor(
    actorFor(at.userId),
    'project.admin',
    projectResource(at.projectId),
    'declaring a testing profile',
  );
  if (denied) return { ok: false, refusals: [{ code: denied.code, path: '/act', detail: denied.detail }] };
  const project = await readProjectDocument(at.projectId);
  const environment = testing.environment;
  const declared = project ? Object.keys(project.document.environments) : [];
  if (environment !== undefined && !declared.includes(environment)) {
    return no(
      'SUPPORT_FORGE_ACT_SHAPE',
      '/testing/environment',
      `${environment} is no environment of this project; it declares ${declared.join(', ') || 'none'}. Nothing was done`,
    );
  }
  const profileId = input.item;
  const held = await readTestingProfile(at.projectId, profileId);
  const base = held?.document ?? {
    $schema: `${SCHEMA_BASE}/testing-profile-v1.json` as const,
    version: 1 as const,
    id: profileId,
    actors: {},
    services: {},
    limits: [],
  };
  const document = { ...base, actors: { ...base.actors, ...(testing.actors ?? {}) } };
  const guard = await requireProfileWriter({ ...at, profileId, agency: 'human' });
  const written = await writeTestingProfile({
    ...at,
    profileId,
    baseRevision: held?.revision ?? null,
    raw: document,
    guard,
  });
  if (!written.ok) return refusedBy(written.refusals);
  const actors = Object.keys(document.actors);
  const said = `testing profile ${profileId} ${held ? 'updated' : 'declared'}${actors.length > 0 ? `, signing in as ${actors.join(', ')}` : ', with no actor yet'}`;
  if (environment === undefined || !project) return { ok: true, value: { key: profileId, recorded: `${said}.` } };
  const env = project.document.environments[environment];
  const tier = env?.tier ?? 'production';
  if (env?.testing === profileId) {
    return { ok: true, value: { key: profileId, recorded: `${said}; ${environment} already signs in through it.` } };
  }
  const next = {
    ...project.document,
    environments: { ...project.document.environments, [environment]: { ...env, testing: profileId } },
  };
  const attached = await writeProjectConfig({
    ...at,
    agency: 'human',
    baseRevision: project.revision,
    raw: next,
    change: {
      reason: reason ?? `testing profile ${profileId} attached as he asked in the room`,
      paths: [`environments.${environment}.testing`],
    },
  });
  if (!attached.ok) {
    return refusedBy(
      attached.refusals,
      `${said}, and making it the testing profile of ${environment} was refused by the project document's door: `,
    );
  }
  return {
    ok: true,
    value: {
      key: profileId,
      recorded: `${said}; ${environment} (${tier}) now signs in through it.`,
    },
  };
}
