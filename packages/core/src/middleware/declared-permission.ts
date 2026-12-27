// What an action declares it needs (REQ-12 BC-20, ISS-824): a REST route where it is mounted, an MCP
// tool per action. Held where the published API reads it: the registry sits beside the auth gates'
// (`declared-gate.ts`) so the contract generator reads both off the mounted handler without reaching
// into the permissions module; `permissions/declared.ts` registers here and enforces.

import type { OrgPermission, ProjectPermission } from '@forge/contracts/permissions';

/** Where the project or organization a declared permission is held on is found. */
export type PermissionOn =
  /** The REST path parameter that names it. */
  | { param: string }
  /** The MCP call argument that names it. */
  | { arg: string }
  /** The handler finds it, as this says (`the issue's project`); it checks with requireDeclared. */
  | { resolved: string };

/**
 * Who may call an action that needs no project or organization permission:
 * - `public`: anyone, with no credential (a liveness probe, the published contract, a guide);
 * - `credential`: whoever the route's credential gate admits, that gate being the whole check (a
 *   platform administrator, a paired box, a running job's token);
 * - `own-credential`: a route with no auth gate, whose handler checks the credential `why` names;
 * - `self`: any signed-in caller, on rows that are the caller's own; the handler reads only those,
 *   which is a data rule, not a permission.
 */
export type PermissionlessAccess = 'public' | 'credential' | 'own-credential' | 'self';

/**
 * The permission a rule-decided action never goes below, held on the project or organization a path
 * parameter or a call argument names and checked at the door before the rule runs.
 */
export type RuleFloor = {
  permission: ProjectPermission | OrgPermission;
  on: { param: string } | { arg: string };
};

export type DeclaredPermission =
  /** A project permission, or an organization's (`org.*`), held on the project or org `on` names. */
  | { permission: ProjectPermission | OrgPermission; on: PermissionOn }
  | { permission: null; access: PermissionlessAccess; why: string }
  /**
   * The handler's named rule decides who may (the row, the input or the caller kind, or a named
   * refusal answering before any permission): `rule` is `<file under src>:<exported function>`, the
   * code that decides; `floor`, where there is one, is checked at the door first.
   */
  | { permission: null; access: 'rule'; rule: string; why: string; floor?: RuleFloor }
  /** A platform (instance) administrator, the address on the instance's admin list, checked at the door. */
  | { permission: null; access: 'instance-admin'; why: string };

/** A declaration written as data, for a door that is not middleware (an MCP tool's action). */
export const onArg = (
  permission: ProjectPermission | OrgPermission,
  arg = 'projectId',
): DeclaredPermission => ({ permission, on: { arg } });

export const onResolved = (
  permission: ProjectPermission | OrgPermission,
  how: string,
): DeclaredPermission => ({ permission, on: { resolved: how } });

export const permissionless = (access: PermissionlessAccess, why: string): DeclaredPermission => ({
  permission: null,
  access,
  why,
});

/** A declaration decided by the handler's named rule, as data, for a tool's action. */
export const byRule = (rule: string, why: string, floor?: RuleFloor): DeclaredPermission =>
  floor === undefined
    ? { permission: null, access: 'rule', rule, why }
    : { permission: null, access: 'rule', rule, why, floor };

/** A declaration that only a platform (instance) administrator may call the action, as data. */
export const instanceAdmin = (why: string): DeclaredPermission => ({
  permission: null,
  access: 'instance-admin',
  why,
});

const RENDERED_ACCESS: Record<PermissionlessAccess | 'instance-admin', string> = {
  credential: 'none',
  'own-credential': 'ownCredential',
  self: 'self',
  public: 'public',
  'instance-admin': 'instanceAdmin',
};

/**
 * How the published contracts name a declaration: `x-forge-permission` on a route or an action,
 * `{ permission, on }`; `{ rule, why, floor?: { permission, on } }` where the handler's named rule
 * decides; or `{ none | ownCredential | self | public | instanceAdmin: why }`.
 */
export function renderedPermission(declared: DeclaredPermission): Record<string, unknown> {
  if (declared.permission !== null) return { permission: declared.permission, on: declared.on };
  if (declared.access === 'rule') {
    const { rule, why, floor } = declared;
    return floor === undefined ? { rule, why } : { rule, why, floor };
  }
  return { [RENDERED_ACCESS[declared.access]]: declared.why };
}

/**
 * The permission each of an MCP tool's actions needs: one declaration for the tool or one per
 * action, enforced before the handler by every door that serves the tool and published per action
 * in the MCP contract. Distinct from a tool's `grant`, which is what a token must have been granted;
 * this is what its holder must hold.
 */
export type ToolPermission =
  | DeclaredPermission
  | { readonly byAction: Readonly<Record<string, DeclaredPermission>> };

/** What a tool's action declares, or undefined where it declares none, which the MCP contract refuses. */
export function toolPermissionFor(
  declaredFor: ToolPermission | undefined,
  action: unknown,
): DeclaredPermission | undefined {
  if (declaredFor === undefined) return undefined;
  if (!('byAction' in declaredFor)) return declaredFor;
  return typeof action === 'string' && Object.hasOwn(declaredFor.byAction, action)
    ? declaredFor.byAction[action]
    : undefined;
}

/** The actions a tool's input takes: its `action` enum or const, or none for a tool with no action. */
export function toolActionsOf(inputSchema: Record<string, unknown>): string[] {
  const action = (inputSchema.properties as Record<string, Record<string, unknown>> | undefined)
    ?.action;
  if (Array.isArray(action?.enum)) return action.enum.map(String);
  if (action?.const !== undefined) return [String(action.const)];
  return [];
}

/**
 * Where a tool's declaration falls short, as every door reads it (ISS-824, ISS-947): `undeclared`
 * names each act that declares no permission (`tool.action`, or `tool` for one taking no action),
 * `unknown` each `tool.action` a per-action declaration names that the tool does not take. `served`
 * narrows the actions owed a declaration to those a door serves (the chat's allowlist); the
 * declaration may still name only actions the input takes.
 */
export function toolPermissionGaps(
  tool: {
    name: string;
    inputSchema: Record<string, unknown>;
    permission?: ToolPermission | undefined;
  },
  served?: readonly string[],
): { undeclared: string[]; unknown: string[] } {
  const actions = toolActionsOf(tool.inputSchema);
  const owed = served ?? actions;
  const undeclared =
    actions.length === 0
      ? toolPermissionFor(tool.permission, undefined) === undefined
        ? [tool.name]
        : []
      : owed
          .filter((action) => toolPermissionFor(tool.permission, action) === undefined)
          .map((action) => `${tool.name}.${action}`);
  const unknown =
    tool.permission && 'byAction' in tool.permission
      ? Object.keys(tool.permission.byAction)
          .filter((action) => !actions.includes(action))
          .map((action) => `${tool.name}.${action}`)
      : [];
  return { undeclared, unknown };
}

const declared = new WeakMap<object, DeclaredPermission>();

/** What the API contract reads off a mounted handler. */
export const declaredPermissions: Pick<WeakMap<object, DeclaredPermission>, 'get'> = declared;

/** Records what a mounted middleware declares; only `permissions/declared.ts` writes here. */
export function registerDeclaredPermission(handler: object, declaration: DeclaredPermission): void {
  declared.set(handler, declaration);
}
