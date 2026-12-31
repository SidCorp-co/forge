export type { ProjectPermission } from '@forge/contracts/permissions';
export { actorFor } from './actor.js';
export { adminsToAsk } from './admins-to-ask.js';
export {
  type AgentCredentialFence,
  agentCredentialFence,
  agentCredentialGrant,
  boxCredentialFence,
  refenceAgentCredentials,
  refenceBoxCredentials,
  regrantAgentCredentials,
  withAgentFenceLock,
} from './agent-fence.js';
export { runBoxFenceBackfillOnce } from './box-fence-backfill.js';
export { runNamedByCall } from './call-run.js';
export { callerSeatOf, type SeatCaller } from './caller-seat.js';
export {
  can,
  heldPermissions,
  holdersOf,
  holds,
  holdsOrg,
  orgResource,
  type PermissionActor,
  type PermissionFacts,
  permissionFactsOf,
  permissionRefusal,
  permissionRefusalFor,
  projectResource,
  requireCan,
  requireHeld,
  requireOrgCan,
  requireOrgHeld,
  visibleFilter,
} from './can.js';
export {
  assertToolDeclaresPermission,
  byRule,
  type DeclaredPermission,
  declaredPermissions,
  enforceDeclared,
  instanceAdmin,
  onArg,
  onResolved,
  type PermissionlessAccess,
  type PermissionOn,
  permissionless,
  type RuleFloor,
  requireDeclared,
  requireDeclaredHeld,
  requireDeclaredOn,
  requireDeclaredOr,
  requireDeclaredOrg,
  requiresByRule,
  requiresInstanceAdmin,
  requiresNoPermission,
  requiresOnParam,
  requiresOnResolved,
  requiresOwnCredential,
  requiresPublic,
  requiresSelf,
  runDeclaredTool,
  type ToolPermission,
  toolPermissionFor,
} from './declared.js';
export {
  holderNames,
  type NamedHolder,
  namedHolders,
  personBesideHolders,
} from './holders-named.js';
export {
  actsAsMaster,
  isMasterCredential,
  MASTER_GRANTS,
  type MasterAsk,
  masterActRefusal,
  masterFacts,
  masterFactsOf,
  placedMasterSeat,
  requireMasterAct,
} from './master-acts.js';
export {
  addOrgMember,
  addProjectMembers,
  lockProjectMemberGrants,
  removeOrgMember,
  removeProjectMember,
  updateOrgMember,
  updateProjectMember,
} from './memberships.js';
export { providePermissionsPorts } from './ports.js';
export { readsTechnical } from './project-lens.js';
export { resolveTurnAuthority } from './turn-authority.js';
