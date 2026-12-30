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
import type { RecordEventField } from '../record-events/store.js';
import {
  type NamedBuild,
  opsReadingFault,
  probeNote,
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
    issue: { id: string; projectId: string };
    criterion: { id: string; n: number; class: CriterionClass | null };
    draft: { verdict: string; probe?: VerdictProbe | undefined };
    /** The build the verdict names, which an ops reading must have observed. */
    build: NamedBuild | null;
    now?: Date;
  },
): Promise<string | null> {
  const { criterion } = args;
  const { verdict } = args.draft;
  const probe = args.draft.probe ?? null;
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
  const routing = probe?.kind === 'request' ? await productionRouting(args.issue.projectId) : null;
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
    .values({ criterionId: criterion.id, issueId: args.issue.id, kind: probe.kind, spec: probe })
    .returning({ id: criterionProbes.id });
  if (!row) throw new Error('criterion_probes insert returned no row');
  return row.id;
}

/** The probe fields of a verdict's kernel record: what it rests on, and an ops reading in full. */
export function verdictProbeFields(
  verdict: string,
  criterionClass: CriterionClass | null,
  probeId: string | null,
  sent: VerdictProbe | null | undefined,
): RecordEventField[] {
  const ops = sent?.kind === 'ops' ? sent : null;
  const note = probeNote(verdict, criterionClass, probeId, ops);
  const out: RecordEventField[] = note ? [{ key: 'probe', value: note }] : [];
  // the ops reading lives on this record alone: who read it, when, what, its answer, and its build
  if (ops) {
    out.push(
      { key: 'ops-reader', value: ops.ops.reader },
      { key: 'ops-read-at', value: ops.ops.readAt },
      { key: 'ops-read', value: ops.ops.read },
      { key: 'ops-target', value: ops.ops.target },
      { key: 'ops-answer', value: ops.ops.answer },
      { key: 'ops-build', value: ops.ops.build },
    );
  }
  return out;
}

/** The build a verdict's resolved identity names, as an ops reading must have observed it. */
export function namedBuildOf(identity: {
  identityKind?: string | null | undefined;
  commitSha?: string | null | undefined;
  runtimeRef?: string | null | undefined;
  releaseVersion?: string | null | undefined;
}): NamedBuild | null {
  if (identity.identityKind === 'commit' && identity.commitSha) {
    return { kind: 'commit', value: identity.commitSha };
  }
  if (identity.identityKind === 'runtime' && identity.runtimeRef) {
    return { kind: 'runtime', value: identity.runtimeRef };
  }
  if (identity.identityKind === 'release' && identity.releaseVersion) {
    return { kind: 'release', value: identity.releaseVersion };
  }
  return null;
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
