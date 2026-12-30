// The kept probes of an issue's criteria (REQ-36 BC-6; ISS-469): the probe a verdict sends is kept,
// a verdict that sends none rests on its criterion's newest, and the criteria read answers each
// criterion's kept probe. The rules are `probe-rules.ts`; nothing here runs a probe.

import type {
  CriterionProbe,
  CriterionProbeView,
  ProbeRouting,
  VerdictProbe,
} from '@forge/contracts/criterion-probes';
import type { CriterionClass } from '@forge/contracts/issue-design';
import { desc, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { criterionProbes } from '../../db/schema-issue-criteria.js';
import { RefusalError } from '../../lib/refusal.js';
import { type IssueProjectDocument, readProjectDocument } from '../ports.js';
import {
  type NamedBuild,
  opsReadingFault,
  probeRouteRefusal,
  probeRuleFault,
  probeSecretRefusals,
  restsOnKept,
} from './probe-rules.js';

type DeclaredEnvironment = IssueProjectDocument['environments'][string] & {
  url?: string | undefined;
  services?: Record<string, string> | undefined;
  routes?: Record<string, string[]> | undefined;
  deployment?: { mode?: string | undefined } | undefined;
};

/**
 * The production environment whose origin a kept request probe is checked against; null where none
 * is: no production, or one deployed outside Forge, which no release run deploys.
 */
async function productionRouting(projectId: string): Promise<ProbeRouting | null> {
  const document = (await readProjectDocument(projectId))?.document ?? null;
  const environments = Object.entries(document?.environments ?? {}) as [
    string,
    DeclaredEnvironment,
  ][];
  const found = environments.find(([, e]) => e.tier === 'production');
  if (!found || found[1].deployment?.mode === 'external') return null;
  const [environment, e] = found;
  return { environment, url: e.url ?? null, services: e.services ?? {}, routes: e.routes ?? null };
}

/** The probe a criterion keeps: its newest, which a verdict sending none rests on. */
export async function keptProbeIdOf(tx: Tx, criterionId: string): Promise<string | null> {
  const [row] = await tx
    .select({ id: criterionProbes.id })
    .from(criterionProbes)
    .where(eq(criterionProbes.criterionId, criterionId))
    .orderBy(desc(criterionProbes.createdAt), desc(criterionProbes.id))
    .limit(1);
  return row?.id ?? null;
}

/**
 * The probe a verdict rests on, kept first where the verdict sends one; null where it rests on none.
 * Refuses, before anything is written, a probe holding a credential, a probe on a code property or
 * a server-side check, a request the production origin it names does not answer, and a pass or short on an observable criterion that neither sends a probe nor finds one
 * kept. An ops reading is checked against the build the verdict names and kept nowhere but the
 * verdict's own record: nothing replays it, so a later verdict never rests on it.
 */
export async function probeOfVerdict(
  tx: Tx,
  args: {
    issueId: string;
    projectId: string;
    criterion: { id: string; n: number; class: CriterionClass | null };
    verdict: string;
    probe: VerdictProbe | null;
    /** The build the verdict names, which an ops reading must have observed. */
    build: NamedBuild | null;
    now?: Date;
  },
): Promise<string | null> {
  const { criterion, verdict, probe } = args;
  const kept = probe ? null : await keptProbeIdOf(tx, criterion.id);
  const fault = probeRuleFault({
    criterion: criterion.n,
    criterionClass: criterion.class,
    verdict,
    sent: probe !== null,
    kept: kept !== null,
    ops: probe?.kind === 'ops',
  });
  const unread =
    probe?.kind === 'ops'
      ? opsReadingFault(criterion.n, probe, args.build, args.now ?? new Date())
      : null;
  const routing = probe?.kind === 'request' ? await productionRouting(args.projectId) : null;
  const service = probe && routing ? probeRouteRefusal(probe, routing) : null;
  const refusals = [
    ...(fault ? [fault] : []),
    ...(unread ? [unread] : []),
    ...(probe ? probeSecretRefusals(probe) : []),
    ...(service ? [service] : []),
  ];
  if (refusals.length > 0) throw new RefusalError(refusals, 'VERDICT_REFUSED');
  if (!probe) {
    // a code property and a server-side check rest on no probe, even one kept before a reclass
    const owesNone = criterion.class === 'code_property' || criterion.class === 'server_side';
    return kept && !owesNone && restsOnKept(verdict) ? kept : null;
  }
  if (probe.kind === 'ops') return null;
  const [row] = await tx
    .insert(criterionProbes)
    .values({ criterionId: criterion.id, issueId: args.issueId, kind: probe.kind, spec: probe })
    .returning({ id: criterionProbes.id });
  if (!row) throw new Error('criterion_probes insert returned no row');
  return row.id;
}

/** Each criterion's kept probe, by criterion id; a criterion that keeps none is absent. */
export async function keptProbesOf(
  executor: Pick<Tx, 'select'>,
  criterionIds: readonly string[],
): Promise<Map<string, CriterionProbeView>> {
  if (criterionIds.length === 0) return new Map();
  const rows = await executor
    .select()
    .from(criterionProbes)
    .where(inArray(criterionProbes.criterionId, [...criterionIds]))
    .orderBy(desc(criterionProbes.createdAt), desc(criterionProbes.id));
  const out = new Map<string, CriterionProbeView>();
  for (const row of rows) {
    if (out.has(row.criterionId)) continue;
    out.set(row.criterionId, {
      ...(row.spec as CriterionProbe),
      id: row.id,
      keptAt: row.createdAt.toISOString(),
    });
  }
  return out;
}
