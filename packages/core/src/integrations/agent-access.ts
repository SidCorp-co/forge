import { holdersToAsk } from './admin-holders.js';
import type { AgentPathKind, IntegrationDeclaration } from './types.js';

export const AGENT_ACCESS_VALUES = ['none', 'all'] as const;
export type AgentAccess = (typeof AGENT_ACCESS_VALUES)[number];

export const AGENT_ACCESS_CLOSED: AgentAccess = 'none';

export function grantHolds(
  decl: Pick<IntegrationDeclaration, 'capabilities'> | undefined,
  binding: { agentAccess: string },
): boolean {
  if (!decl || decl.capabilities.agentPath.kind === 'none') return false;
  if (decl.capabilities.agentPath.kind === 'permission') return true;
  return binding.agentAccess === 'all';
}

/** Which authorization tier a write to this binding's grant takes. */
export function agentAccessTier(
  decl: Pick<IntegrationDeclaration, 'capabilities'> | undefined,
): 'project-admin' | 'org-admin' | 'refused' {
  const kind: AgentPathKind | undefined = decl?.capabilities.agentPath.kind;
  if (!decl || kind === 'none' || kind === 'permission' || kind === undefined) return 'refused';
  return kind === 'direct-mcp' ? 'org-admin' : 'project-admin';
}

/** The sentence a caller gets for granting access on a provider that takes no grant. */
export function agentAccessRefusedMessage(
  provider: string,
  decl: Pick<IntegrationDeclaration, 'capabilities'> | undefined,
): string {
  const path = decl?.capabilities.agentPath;
  if (path?.kind === 'permission') {
    return `\`${provider}\` takes no agent access grant: whoever holds \`${path.permission}\` on the project may use it, agent or person, and nothing on the binding narrows that. Leave \`agentAccess\` out or send \`none\`.`;
  }
  return `\`${provider}\` declares no agent path, so there is nothing for an agent to be granted. Whether agents may use an integration is only a question for a provider core answers tools from, or one whose MCP server the run reaches through Forge's relay.`;
}

/**
 * The sentence an agent-facing tool gives for a binding nobody has granted: the setting, its door
 * and whom to ask. The why lives in the integration-door card and the master guide.
 */
export async function notGrantedMessage(
  projectId: string,
  provider: string,
  bindingId: string,
): Promise<string> {
  return `binding ${bindingId} (${provider}) has agentAccess none. It is set to \`all\` with PUT /api/projects/${projectId}/bindings/${bindingId} (project.admin). ${await holdersToAsk(projectId)}`;
}

/** What a read of a provider nobody bound says: the door that binds it and whom to ask (ISS-2394). */
export async function noBindingDoor(projectId: string, provider: string): Promise<string> {
  return `A ${provider} connection is bound with POST /api/integration-connections/:id/bindings (project.admin), body { projectId: "${projectId}" }; GET /api/integration-connections lists what the organization holds. ${await holdersToAsk(projectId)}`;
}
