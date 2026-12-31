// A project that deploys through a binding but declares no production environment (ISS-1488): a
// release reads shipped only through the production environment's deploy (`release-path.ts:
// releaseModeOf`, "no production environment: none"), so such a project's releases stay landed and no
// automatic-release ruling can be recorded. It is policy input (`VISION: kernel-hard-policy-soft`),
// so it is named, at the write that leaves it so and in the project's status, and never refused or
// declared for the project. One predicate, read by both.

import { type Said, say, sayEn } from '@forge/contracts/said';
import type { CONNECTOR_REPORT_MISSING } from './connector-policy.js';
import { productionOf } from './promotion-path.js';
import type { ProjectDocument } from './schema.js';

/** A warning in the refusal shape, with a code of its own: a warning never joins the refusal vocabulary. */
export interface ConfigWarning {
  code:
    | typeof PRODUCTION_ENVIRONMENT_NOT_DECLARED
    | typeof CONNECTOR_REPORT_MISSING
    | typeof TESTING_SECRET_OWED;
  path: string;
  detail: string;
}

export const PRODUCTION_ENVIRONMENT_NOT_DECLARED = 'PRODUCTION_ENVIRONMENT_NOT_DECLARED';
export const TESTING_SECRET_OWED = 'TESTING_SECRET_OWED';

/**
 * Whether the project holds a deploy binding (an active binding of role `deploy`, the role an
 * environment's `deployment.binding` and a release's deploy read, `bindings.ts:referencedAs`) while
 * its document declares no environment of tier `production` (`promotion-path.ts:productionOf`; no
 * document declares none). The sentence says what to declare; null where there is no gap.
 */
export function productionGapOf(
  document: ProjectDocument | null,
  activeBindings: readonly { role: string }[],
): { code: typeof PRODUCTION_ENVIRONMENT_NOT_DECLARED; says: Said; detail: string } | null {
  if (!activeBindings.some((b) => b.role === 'deploy')) return null;
  if (document !== null && productionOf(document) !== null) return null;
  const says = say('standing.config.noProductionEnvironment');
  return { code: PRODUCTION_ENVIRONMENT_NOT_DECLARED, says, detail: sayEn(says) };
}

/** The gap as the config door's warning, in the refusal shape (`{ code, path, detail }`). */
export function productionWarningsOf(
  document: ProjectDocument,
  activeBindings: readonly { role: string }[],
): ConfigWarning[] {
  const gap = productionGapOf(document, activeBindings);
  return gap ? [{ code: gap.code, path: '/environments', detail: gap.detail }] : [];
}
