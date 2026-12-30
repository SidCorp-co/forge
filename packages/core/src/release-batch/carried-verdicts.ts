import type { IntegrationProof, ReleaseVerdictReading } from '@forge/contracts/release-page';
import { and, asc, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { flatRows } from '../db/flat-rows.js';
import { inIds } from '../db/raw-sql.js';
import { rowsPerId } from '../db/read-memo.js';
import { criterionVerdicts } from '../db/schema-issue-criteria.js';
import {
  builderFactsMarkedSql,
  type LatestVerdict,
  notCloseVerdictSql,
  readWithBuilderFacts,
  voidedUpTo,
} from '../issues/index.js';
import type { LatestReading } from './criterion-reading.js';

export interface CarriedVerdict extends ReleaseVerdictReading {
  id: string;
  criterionId: string;
  reason: string | null;
  evidence: readonly string[];
  agency: 'human' | 'agent';
  byBuilder: boolean;
  authored: boolean;
  recordedAt: string;
  integrationProof?: IntegrationProof | null;
  named?: VerdictNamed | null;
  /** The path prefixes the verdict rests on, which a carry to a later build weighs (ISS-845); null where none. */
  covers?: readonly string[] | null;
}

type VerdictNamed = Pick<
  LatestVerdict,
  | 'designWorkflowId'
  | 'designFlow'
  | 'designRevision'
  | 'contractRef'
  | 'contractVersion'
  | 'storefrontDrafts'
  | 'storefrontEnvironment'
  | 'corroboration'
  | 'corroborationNote'
>;

const namedSql = sql<VerdictNamed | null>`CASE WHEN ${criterionVerdicts.identityKind} IN ('design', 'contract', 'storefront_draft') THEN jsonb_build_object(
  'designWorkflowId', ${criterionVerdicts.designWorkflowId},
  'designFlow', (SELECT w.flow FROM project_workflows w WHERE w.id = ${criterionVerdicts.designWorkflowId}),
  'designRevision', ${criterionVerdicts.designRevision},
  'contractRef', ${criterionVerdicts.contractRef},
  'contractVersion', ${criterionVerdicts.contractVersion},
  'storefrontDrafts', ${criterionVerdicts.storefrontDrafts},
  'storefrontEnvironment', ${criterionVerdicts.storefrontEnvironment},
  'corroboration', ${criterionVerdicts.corroboration},
  'corroborationNote', ${criterionVerdicts.corroborationNote}) END`;

const NAMES_NOTHING: VerdictNamed = {
  designWorkflowId: null,
  designFlow: null,
  designRevision: null,
  contractRef: null,
  contractVersion: null,
  storefrontDrafts: null,
  storefrontEnvironment: null,
  corroboration: null,
  corroborationNote: null,
};

export function latestCarried(own: readonly CarriedVerdict[]): LatestReading | null {
  const v = own.at(-1);
  if (!v) return null;
  return {
    ...v,
    ...(v.named ?? NAMES_NOTHING),
    identityKind: v.identityKind as LatestVerdict['identityKind'],
    createdAt: v.at,
    authorAgency: v.agency,
  };
}

/** Every verdict on `criterionIds`, by criterion, each oldest first and keyed so no reader scans them all (contracts `criterionReadingsAt`). */
export async function carriedVerdictsOf(
  criterionIds: readonly string[],
): Promise<Map<string, CarriedVerdict[]>> {
  const out = new Map<string, CarriedVerdict[]>();
  if (criterionIds.length === 0) return out;
  const ids = [...new Set(criterionIds)];
  // every project's asks before the quiet point are one read (ISS-1070 r6)
  const rows = await rowsPerId('carriedVerdicts', ids, carriedRowsOf, (v) => v.criterionId);
  for (const v of rows) {
    const held = out.get(v.criterionId) ?? [];
    const at = v.createdAt.toISOString();
    held.push({
      id: v.id,
      criterionId: v.criterionId,
      verdict: v.verdict as CarriedVerdict['verdict'],
      identityKind: v.identityKind,
      commitSha: v.commitSha,
      runtimeRef: v.runtimeRef,
      releaseVersion: v.releaseVersion,
      acceptedOn: v.acceptedOn,
      at,
      reason: v.reason,
      evidence: v.evidence ?? [],
      agency: v.agency,
      byBuilder: v.byBuilder === true,
      authored: v.authored === true,
      recordedAt: at,
      integrationProof: v.integrationProof,
      named: v.named,
      covers: v.covers,
    });
    out.set(v.criterionId, held);
  }
  return out;
}

const carriedFields = {
  id: criterionVerdicts.id,
  issueId: criterionVerdicts.issueId,
  criterionId: criterionVerdicts.criterionId,
  verdict: criterionVerdicts.verdict,
  reason: criterionVerdicts.reason,
  identityKind: criterionVerdicts.identityKind,
  commitSha: criterionVerdicts.commitSha,
  runtimeRef: criterionVerdicts.runtimeRef,
  releaseVersion: criterionVerdicts.releaseVersion,
  acceptedOn: criterionVerdicts.acceptedOn,
  evidence: criterionVerdicts.evidence,
  agency: criterionVerdicts.authorAgency,
  createdAt: criterionVerdicts.createdAt,
  integrationProof: criterionVerdicts.integrationProof,
  covers: criterionVerdicts.covers,
  named: namedSql,
  byBuilder: sql<boolean | null>`vb.by_builder`,
  factMissing: sql<boolean>`(vb.verdict_id IS NULL)`,
  factOwed: sql<boolean>`(vb.verdict_id IS NULL OR ${builderFactsMarkedSql(sql`${criterionVerdicts.issueId}`)})`,
  authored: sql<boolean>`(${criterionVerdicts.authorUserId} IS NOT NULL OR ${criterionVerdicts.authorDeviceId} IS NOT NULL)`,
};

const carriedRowsOf = (ids: readonly string[]) =>
  readWithBuilderFacts(
    db,
    () =>
      flatRows(
        carriedFields,
        db
          .select(carriedFields)
          .from(criterionVerdicts)
          .leftJoin(sql`verdict_builder_facts vb`, sql`vb.verdict_id = ${criterionVerdicts.id}`)
          // a close's verdict is its builder's word, never a judging of what shipped (ISS-1148)
          .where(
            and(
              inIds(criterionVerdicts.criterionId, ids),
              notCloseVerdictSql(criterionVerdicts.reason),
            ),
          )
          .orderBy(asc(criterionVerdicts.createdAt), asc(criterionVerdicts.id)),
      ),
    (v) => (v.factOwed ? { issueId: v.issueId, missing: v.factMissing } : null),
  );

export function splitAtReopen(
  own: readonly CarriedVerdict[],
  reopenedAt: Date | undefined,
): { voidedBy: Date | undefined; kept: CarriedVerdict[]; voided: CarriedVerdict[] } {
  const newestFirst = [...own].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  const voidedBy = voidedUpTo(newestFirst, reopenedAt) ?? undefined;
  const cut = voidedBy?.getTime() ?? Number.NEGATIVE_INFINITY;
  const kept: CarriedVerdict[] = [];
  const voided: CarriedVerdict[] = [];
  for (const v of own) (new Date(v.at).getTime() > cut ? kept : voided).push(v);
  return { voidedBy, kept, voided };
}
