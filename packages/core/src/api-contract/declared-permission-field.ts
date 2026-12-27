// What both generated contracts publish of a declared permission, and the refusal each generator
// gives a route or a tool action that declares none (REQ-12 BC-20, ISS-824). There is no exception:
// an undeclared route or action stops `contracts:generate`, so the published contracts name the
// permission of every operation and every action they describe.

import { type DeclaredPermission, renderedPermission } from '../middleware/declared-permission.js';

/** The operation's `x-forge-permission`, and why it is refused where it carries more than one. */
export function permissionField(declared: readonly DeclaredPermission[]): {
  field: Record<string, unknown>;
  refusal: string | null;
} {
  const first = declared[0];
  return {
    field: first === undefined ? {} : { 'x-forge-permission': renderedPermission(first) },
    refusal:
      declared.length > 1
        ? 'two permission declarations, of which a request would be checked against both'
        : null,
  };
}

/** Why a route that declares no permission is refused, or null where it declares one. */
export function undeclaredPermission(
  name: string,
  declared: readonly DeclaredPermission[],
): string | null {
  if (declared.length > 0) return null;
  return `${name}: declares no permission — mount requiresOnParam, requiresOnResolved, requiresByRule, requiresInstanceAdmin, requiresSelf, requiresPublic or requiresNoPermission (permissions/declared.ts) on it`;
}

/** Why a route with no auth gate is refused where nothing says how its caller is admitted. */
export function unstatedNoAuth(
  name: string,
  gates: readonly string[],
  declared: readonly DeclaredPermission[],
): string | null {
  const first = declared[0];
  if (gates.length > 0 || first === undefined) return null;
  const states =
    first.permission === null &&
    ['public', 'own-credential', 'rule'].includes(first.access) &&
    first.why.trim() !== '';
  if (states) return null;
  return `${name}: NO_AUTH_REASON_MISSING — mounts no auth gate and states no reason; mount a gate (requireAuth, requireDevice, requirePat), or say why none: requiresPublic(why) where anyone is answered, requiresOwnCredential(why) naming the credential the handler checks and what it answers, or requiresByRule(rule, why)`;
}

/** Why a tool action (or a tool that takes no action) that declares no permission is refused. */
export function undeclaredActionPermission(name: string): string {
  return `${name}: declares no permission — give the tool a \`permission\` naming it (onArg, onResolved, byRule, instanceAdmin or permissionless, middleware/declared-permission.ts)`;
}
