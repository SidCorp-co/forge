// The permission an action needs, declared once and enforced from that declaration by every door
// (REQ-12 BC-20, ISS-824). A REST route declares it where it is mounted (`requiresOnParam`, ...); an
// MCP tool declares it per action (`McpTool.permission`). The published contracts name it as
// `x-forge-permission`, and `enforceDeclared` is the one check both doors run before the handler:
// a project or organization named by a path parameter or a call argument is checked there; one the
// handler finds itself (from an issue, a body field) is declared `resolved`, and the handler checks
// the declared permission with `requireDeclared` once it has the access, never a permission it
// writes itself.

import { AsyncLocalStorage } from 'node:async_hooks';
import {
  ORG_PERMISSIONS,
  type OrgPermission,
  type ProjectPermission,
} from '@forge/contracts/permissions';
import type { MiddlewareHandler } from 'hono';
import type { OrgMemberRole } from '../db/schema.js';
import { loadOrgRole, loadProjectAccess } from '../lib/authz.js';
import { declaredInputOf, type McpTool } from '../lib/tool.js';
import {
  byRule,
  type DeclaredPermission,
  instanceAdmin,
  onResolved,
  permissionless,
  registerDeclaredPermission,
  toolPermissionFor,
  toolPermissionGaps,
} from '../middleware/declared-permission.js';
import { assertInstanceAdmin } from '../middleware/require-admin.js';
import { badRequest } from '../middleware/route-errors.js';
import { type PermissionFacts, requireHeld, requireOrgHeld } from './can.js';

export type {
  DeclaredPermission,
  PermissionlessAccess,
  PermissionOn,
  RuleFloor,
  ToolPermission,
} from '../middleware/declared-permission.js';
export {
  byRule,
  declaredPermissions,
  instanceAdmin,
  onArg,
  onResolved,
  permissionless,
  toolPermissionFor,
} from '../middleware/declared-permission.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isOrg = (p: ProjectPermission | OrgPermission): p is OrgPermission =>
  (ORG_PERMISSIONS as readonly string[]).includes(p);

/**
 * The permission the running action declared, for its handler's `requireDeclared`, and the project
 * or organization the door checked it on (null where the handler resolves it, or none is needed).
 */
const inEffect = new AsyncLocalStorage<{ declared: DeclaredPermission; checked: string | null }>();

/** The name a door gives the caller and reads a declaration's `param` or `arg` from. */
export type DeclaredCall = {
  userId: string | null;
  /** The id the declaration's `on` names, as the door holds it; undefined where it was not sent. */
  named: (on: { param: string } | { arg: string }) => unknown;
  /** `GET /api/x` or `forge_issues.create`, for a refusal or a wiring defect to name. */
  act: string;
};

/**
 * The one enforcement both doors run before an action's handler: a permission on a project or
 * organization the call names is checked here; one the handler resolves is held for its
 * `requireDeclared`; a permissionless declaration runs the handler as its credential gate admitted.
 */
export async function enforceDeclared<T>(
  declared: DeclaredPermission,
  call: DeclaredCall,
  run: () => Promise<T>,
): Promise<T> {
  let checked: string | null = null;
  if (declared.permission !== null) {
    if (!('resolved' in declared.on)) checked = await heldOnNamed(declared, declared.on, call);
  } else if (declared.access === 'rule' && declared.floor !== undefined) {
    checked = await heldOnNamed(declared.floor, declared.floor.on, call);
  } else if (declared.access === 'instance-admin') {
    await assertInstanceAdmin(call.userId);
  }
  return inEffect.run({ declared, checked }, run);
}

/** `permission` held on the project or organization the call names, the id it was checked on. */
async function heldOnNamed(
  { permission }: { permission: ProjectPermission | OrgPermission },
  on: { param: string } | { arg: string },
  call: DeclaredCall,
): Promise<string> {
  const id = call.named(on);
  const where = 'param' in on ? `path parameter :${on.param}` : `argument ${on.arg}`;
  const what = isOrg(permission) ? 'organization' : 'project';
  if (typeof id !== 'string' || id === '') {
    throw badRequest(
      `${call.act} needs ${permission} on the ${what} its ${where} names, and none was sent`,
    );
  }
  // a call argument reaches here before the tool parses it; a route's parameter after its validator
  if ('arg' in on && !UUID.test(id)) {
    throw badRequest(`${call.act}: ${on.arg} names the ${what} by its uuid`);
  }
  if (isOrg(permission)) {
    requireOrgHeld(id, await loadOrgRole(id, call.userId), permission);
  } else {
    requireHeld(await loadProjectAccess(id, call.userId), permission);
  }
  return id;
}

function wiringDefect(what: string): Error {
  return new Error(
    `requireDeclared: ${what}; declare the permission where the action is mounted (requiresOnResolved for a route, onResolved in a tool's permission) (permissions/declared.ts)`,
  );
}

/** The resolved permission the running action declared, or a wiring defect naming what is missing. */
function resolvedInEffect(): ProjectPermission | OrgPermission {
  const declared = inEffect.getStore()?.declared;
  if (!declared || declared.permission === null) {
    throw wiringDefect('the running action declares no permission for its handler to check');
  }
  return declared.permission;
}

/**
 * The action's declared project permission, held on `access`: a handler that finds its project
 * itself checks what its action declares, so the contract and the check cannot drift. Either door
 * reaches it, since a REST route and an MCP action calling one service each declare their own.
 */
export function requireDeclared(access: PermissionFacts, act?: string): void {
  const permission = resolvedInEffect();
  if (isOrg(permission))
    throw wiringDefect(
      `it declares ${permission}, an organization's, and the handler checks a project`,
    );
  requireHeld(access, permission, act);
}

/**
 * What a shared lookup checks on the project it resolves (an issue key, a row's id): the permission
 * the running action declares where it declares one resolved, or `fallback` where its door already
 * checked a project it named, decided by a rule, or is no door at all (the steward, a job).
 */
export function requireDeclaredOr(
  access: PermissionFacts,
  fallback: ProjectPermission,
  act?: string,
): void {
  const declared = inEffect.getStore()?.declared;
  if (declared && declared.permission !== null && 'resolved' in declared.on) {
    requireDeclared(access, act);
    return;
  }
  requireHeld(access, fallback, act);
}

/**
 * What a service shared by several doors (and by callers that are no door, the steward among them)
 * checks on the project it was handed: nothing more where the running action's door already checked
 * exactly `needed` on this very project; otherwise `needed`, so a service never checks less than it
 * did before its doors declared. A resolved declaration naming another permission is checked too,
 * so what the contract names is never left unchecked.
 */
export async function requireDeclaredOn(
  projectId: string,
  userId: string | null | undefined,
  needed: ProjectPermission,
  act?: string,
): Promise<void> {
  const store = inEffect.getStore();
  if (store?.checked === projectId && store.declared.permission === needed) return;
  requireDeclaredHeld(await loadProjectAccess(projectId, userId), needed, act);
}

/**
 * `requireDeclaredOn` for a service that loads the access itself, so its own not-found answer
 * stands (a preview's, a comment's): `needed` on that access, and a resolved declaration naming
 * another permission as well.
 */
export function requireDeclaredHeld(
  access: PermissionFacts,
  needed: ProjectPermission,
  act?: string,
): void {
  requireHeld(access, needed, act);
  const declared = inEffect.getStore()?.declared;
  if (
    declared &&
    declared.permission !== null &&
    declared.permission !== needed &&
    'resolved' in declared.on
  ) {
    requireDeclared(access, act);
  }
}

/** The action's declared organization permission, held on the org the handler found. */
export function requireDeclaredOrg(orgId: string, role: OrgMemberRole | null): void {
  const permission = resolvedInEffect();
  if (!isOrg(permission))
    throw wiringDefect(
      `it declares ${permission}, a project's, and the handler checks an organization`,
    );
  requireOrgHeld(orgId, role, permission);
}

// ---- the REST door: middleware mounted on the route, read by the contract generator ----

function mounted(declaration: DeclaredPermission): MiddlewareHandler {
  const mw: MiddlewareHandler = (c, next) =>
    enforceDeclared(
      declaration,
      {
        userId: (c.get('userId' as never) as string | undefined) ?? null,
        named: (on) => ('param' in on ? c.req.param(on.param) : undefined),
        act: `${c.req.method} ${c.req.routePath}`,
      },
      () => next(),
    );
  registerDeclaredPermission(mw, declaration);
  return mw;
}

/**
 * The route needs `permission` on the project (or, for an `org.*` permission, the organization)
 * its path parameter `param` names, checked before the handler runs. Mount it after the param
 * validator, so the id it reads is already a valid one.
 */
export function requiresOnParam(
  permission: ProjectPermission | OrgPermission,
  param = 'projectId',
): MiddlewareHandler {
  return mounted({ permission, on: { param } });
}

/**
 * The route needs `permission` on a project or organization its handler finds (`how`, as the
 * contract says it); the handler checks it with `requireDeclared` once it has the access.
 */
export function requiresOnResolved(
  permission: ProjectPermission | OrgPermission,
  how: string,
): MiddlewareHandler {
  return mounted(onResolved(permission, how));
}

/** The route needs no permission beyond its credential gate, for the reason `why`. */
export function requiresNoPermission(why: string): MiddlewareHandler {
  return mounted(permissionless('credential', why));
}

/** The route mounts no auth gate: its handler checks the credential `why` names, and what that reads. */
export function requiresOwnCredential(why: string): MiddlewareHandler {
  return mounted(permissionless('own-credential', why));
}

/** The route reads or writes only the caller's own rows, which its handler selects by the caller. */
export function requiresSelf(why: string): MiddlewareHandler {
  return mounted(permissionless('self', why));
}

/** The route answers anyone, with no credential. */
export function requiresPublic(why: string): MiddlewareHandler {
  return mounted(permissionless('public', why));
}

/**
 * The handler's named rule decides who may (`rule`: `<file under src>:<exported function>`), for the
 * reason `why`: access depends on the row, the input or the caller kind, or a named refusal answers
 * before any permission could. `floor`, where given, is checked at the door first; leave it out where
 * it would answer before a named refusal that answers today.
 */
export function requiresByRule(
  rule: string,
  why: string,
  floor?: { permission: ProjectPermission | OrgPermission; param: string },
): MiddlewareHandler {
  return mounted(
    byRule(
      rule,
      why,
      floor === undefined
        ? undefined
        : { permission: floor.permission, on: { param: floor.param } },
    ),
  );
}

/** Only a platform (instance) administrator may call the route; checked here, never in its handler. */
export function requiresInstanceAdmin(why: string): MiddlewareHandler {
  return mounted(instanceAdmin(why));
}

// ---- the tool door: /mcp and the chat assistant run a tool's action through the same check ----

/**
 * A door that serves a tool it does not publish in a contract (the chat assistant's own toolsets)
 * checks the declaration where it builds the toolset, as `contracts:generate` does for `/mcp`: an
 * act with no permission would be refused on every call by `runDeclaredTool`, so the toolset is
 * refused instead, naming each one (ISS-947). `served` is the door's allowlist of actions.
 */
export function assertToolDeclaresPermission(
  tool: Pick<McpTool, 'name' | 'permission' | 'inputSchema'>,
  served?: readonly string[],
): void {
  const { undeclared, unknown } = toolPermissionGaps(tool, served);
  const faults = [
    ...undeclared.map((act) => `${act} declares no permission`),
    ...unknown.map((act) => `${act} is declared and the tool takes no such action`),
  ];
  if (faults.length === 0) return;
  throw new Error(
    `tool ${tool.name} is not served: ${faults.join('; ')} — give it a \`permission\` (onArg, onResolved, byRule, instanceAdmin or permissionless, middleware/declared-permission.ts)`,
  );
}

/**
 * Runs a tool's action through what it declares, as `/mcp` and the chat assistant both do after the
 * token's grant is judged. A call its input refuses is answered by the tool's input gate; an action
 * that declares no permission is refused here and never reaches its handler (the contract generator
 * refuses a tool whose actions declare none, so this is a call naming an action no declaration has).
 */
export function runDeclaredTool(
  tool: Pick<McpTool, 'name' | 'permission' | 'handler' | 'inputSchema'>,
  args: Record<string, unknown>,
  userId: string | null,
): Promise<unknown> {
  const declared = toolPermissionFor(tool.permission, args.action);
  // a call its own input refuses is answered by the tool's input gate, naming the wrong argument,
  // before any permission read: the handler parses that input first and does nothing else
  const input = declaredInputOf(tool.inputSchema);
  if (input && !input.safeParse(args).success) return tool.handler(args);
  const act = `${tool.name}${typeof args.action === 'string' ? `.${args.action}` : ''}`;
  if (declared === undefined) {
    return Promise.reject(
      badRequest(
        `${act} declares no permission, so it does not run: the tool's actions are those its contract (GET /api/mcp-tools.json) lists with x-forge-permission`,
      ),
    );
  }
  return enforceDeclared(
    declared,
    {
      userId,
      named: (on) => ('arg' in on ? args[on.arg] : undefined),
      act,
    },
    () => tool.handler(args),
  );
}
