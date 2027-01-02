// ISS-2418 c2: an agent's change to a production environment's declaration is a production act.

import type { ActorAgency } from '@forge/contracts/permissions';
import { tierOfResource } from '@forge/contracts/tiers';
import { stableStringify } from '../lib/canonical-json.js';
import type { ConfigChangeRecord } from './config-change.js';
import { recordProductionAct } from './production-acts.js';
import { type ProjectDocument, projectDocumentSchema } from './schema.js';
import { type WriteOutcome, writeProjectDocument } from './service.js';
import { checkOnEnvironments } from './shared-sign-in.js';
import { drizzleConfigStore } from './store.js';

type Environments = ProjectDocument['environments'];

export async function writeProjectConfig(input: {
  projectId: string;
  userId: string;
  agency: ActorAgency;
  baseRevision: number | null;
  raw: unknown;
  change?: ConfigChangeRecord;
}): Promise<WriteOutcome<ProjectDocument>> {
  const stored = await drizzleConfigStore.readProject(input.projectId);
  const written = await writeProjectDocument(input);
  if (!written.ok) return written;
  await recordEnvironmentActs(input, stored?.document, written.held.document);
  const before = projectDocumentSchema.safeParse(stored?.document).data;
  await checkOnEnvironments(input.projectId, before, written.held.document, {
    userId: input.userId,
    tokenId: null,
    agency: input.agency,
  });
  return written;
}

async function recordEnvironmentActs(
  input: { projectId: string; userId: string | null; agency: string | null },
  stored: unknown,
  written: ProjectDocument,
): Promise<void> {
  if (input.agency !== 'agent') return;
  const before: Environments = projectDocumentSchema.safeParse(stored).data?.environments ?? {};
  const after = written.environments;
  const tiers = (envs: Environments) =>
    Object.fromEntries(Object.entries(envs).map(([name, e]) => [name, e.tier]));
  const facts = { environments: { ...tiers(before), ...tiers(after) }, declared: {} };
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const name of [...names].sort()) {
    const was = before[name];
    const now = after[name];
    if (stableStringify(was ?? null) === stableStringify(now ?? null)) continue;
    const tier =
      was?.tier === 'production' && now === undefined
        ? 'production'
        : tierOfResource({ kind: 'environment', name }, facts).tier;
    await recordProductionAct({
      projectId: input.projectId,
      tier,
      act: 'configure',
      door: 'config.write',
      resource: { kind: 'environment', name },
      userId: input.userId,
      agency: input.agency,
      detail: { change: was === undefined ? 'added' : now === undefined ? 'removed' : 'changed' },
    });
  }
}
