import type { ArtifactContextRefusalCode } from '@forge/contracts/workflows';
import { RefusalError } from './refusal.js';

/** A requirement the job cannot be given at its current revision, refused by name. */
export const requirementRefusal = (code: ArtifactContextRefusalCode, key: string, reason: string) =>
  new RefusalError(
    [{ code, path: '', detail: `requirement ${key}: ${reason}` }],
    'ARTIFACT_CONTEXT_UNLOADABLE',
  );

/** The refusal for a head that is unset or not current (REQUIREMENT_REVISION_NOT_CURRENT). */
export function headNotCurrent(row: {
  key: string;
  currentRevision: number | null;
  headState: string | null;
}): RefusalError {
  return requirementRefusal(
    'REQUIREMENT_REVISION_NOT_CURRENT',
    row.key,
    `its head is ${row.currentRevision === null ? 'not set' : `revision ${row.currentRevision} in state ${row.headState ?? 'unknown'}`}; a job is given only a current revision`,
  );
}

/** The latest baseline must pin the current revision: otherwise refused REQUIREMENT_REVISION_NOT_CURRENT. */
export function baselineBehindHead(
  row: { key: string; currentRevision: number | null },
  baselineRevision: number,
): RefusalError | null {
  if (baselineRevision === row.currentRevision) return null;
  return requirementRefusal(
    'REQUIREMENT_REVISION_NOT_CURRENT',
    row.key,
    `its latest baseline pins revision ${baselineRevision}, but the current revision is ${row.currentRevision}; the current revision is re-agreed before a job is given it`,
  );
}
