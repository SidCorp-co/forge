import type { BindingRole } from '../db/release-axes.js';
import {
  AGENT_ACCESS_CLOSED,
  type AgentAccess,
  type AlongsideBinding,
  agentAccessRefusedMessage,
  agentAccessTier,
  findBindingWithConnectionById,
  findConnectionById,
  getAdapter,
  getIntegration,
  heldInboundSecret,
  type IntegrationConnectionRow,
  mintInboundSecret,
  notifyConnectionChanged,
  runInitialHealthcheck,
} from '../integrations/index.js';
import { effectiveProjectRole } from '../lib/authz.js';
import { holdsOrg } from '../permissions/index.js';
import type { ApiRefusal } from './documents.js';
import { announceIntegrationChanged } from './integration-changed.js';
import { isTestProject, testProjectRoomRefusal } from './test-project.js';

interface BindEffects {
  refusals(input: {
    userId: string;
    projectId: string;
    provider: string;
    role: BindingRole;
    label: string;
    agentAccess: AgentAccess;
  }): Promise<ApiRefusal[]>;
  /** `pending` is the connection a create is storing in the same transaction, not readable yet. */
  inboundSecret(connectionId: string, pending?: IntegrationConnectionRow | null): Promise<string>;
  targetRefusals(input: {
    projectId: string;
    bindingId: string;
    userId: string;
    connectionId: string;
    provider: string;
    config: Record<string, unknown>;
    held: Record<string, unknown> | null;
    label: string;
    active: boolean;
    /** The other bindings the same call writes, not stored yet. */
    alongside: readonly AlongsideBinding[];
    /** The connection itself, where it is not stored yet. */
    connection?: IntegrationConnectionRow;
  }): Promise<ApiRefusal[]>;
  /** The config as it is stored: the provider's `settleBindingConfig`, where it declares one. */
  settleConfig(input: {
    bindingId: string;
    provider: string;
    config: Record<string, unknown>;
    held: Record<string, unknown> | null;
  }): Promise<
    { ok: true; config: Record<string, unknown> } | { ok: false; refusals: ApiRefusal[] }
  >;
  afterWrite(input: {
    bindingId: string;
    projectId: string;
    connectionId: string;
    provider: string;
    role: BindingRole;
    config: Record<string, unknown>;
    created: boolean;
  }): Promise<Record<string, unknown>>;
}

export const bindEffects: BindEffects = {
  async refusals({ userId, projectId, provider, role, label, agentAccess }) {
    const out: ApiRefusal[] = [];
    const onlyRole = getIntegration(provider)?.capabilities.onlyRole;
    if (onlyRole ? role !== onlyRole : role === 'monitoring') {
      out.push({
        code: 'BINDING_ROLE_UNSUPPORTED',
        path: '/role',
        detail: onlyRole
          ? `\`${provider}\` is bound with role "${onlyRole}" only, and this binding names "${role}".`
          : `role "monitoring" binds a monitoring connection, and \`${provider}\` is not one.`,
      });
    }
    if (label !== '' && !getIntegration(provider)?.capabilities.multiBinding) {
      out.push({
        code: 'BINDING_LABEL_UNSUPPORTED',
        path: '/target/label',
        detail: `\`${provider}\` holds one binding per project, so its target takes no \`label\`; a label names one of several bindings of a provider that declares \`multiBinding\`.`,
      });
    }
    if (provider === 'rocketchat' && (await isTestProject(projectId))) {
      out.push(testProjectRoomRefusal('/target', 'it binds no chat room'));
    }
    if (agentAccess === AGENT_ACCESS_CLOSED) return out;
    const decl = getIntegration(provider);
    const tier = agentAccessTier(decl);
    if (tier === 'refused') {
      out.push({
        code: 'AGENT_ACCESS_UNSUPPORTED',
        path: '/agentAccess',
        detail: agentAccessRefusedMessage(provider, decl),
      });
    } else if (tier === 'org-admin') {
      const access = await effectiveProjectRole(userId, projectId);
      if (!holdsOrg(access?.orgRole ?? null, 'org.admin')) {
        out.push({
          code: 'AGENT_ACCESS_NEEDS_ORG_ADMIN',
          path: '/agentAccess',
          detail: `granting agents ${provider} puts its credential on a runner box, which takes an admin of this project's organisation.`,
        });
      }
    }
    return out;
  },

  async inboundSecret(connectionId, pending) {
    const connection = pending ?? (await findConnectionById(connectionId));
    return (connection && heldInboundSecret(connection)) ?? mintInboundSecret();
  },

  async targetRefusals({
    projectId,
    bindingId,
    userId,
    connectionId,
    provider,
    config,
    held,
    label,
    active,
    alongside,
    ...given
  }) {
    const verify = getAdapter(provider)?.verifyBindingTarget;
    if (!verify) return [];
    const connection = given.connection ?? (await findConnectionById(connectionId));
    if (!connection) return [];
    const refused = await verify({
      projectId,
      bindingId,
      userId,
      connection,
      config,
      held,
      label,
      active,
      alongside,
    });
    return refused.map((r) => ({ ...r, path: `/target${r.path}` }));
  },

  async settleConfig({ bindingId, provider, config, held }) {
    const settle = getAdapter(provider)?.settleBindingConfig;
    if (!settle) return { ok: true, config };
    const settled = await settle({ bindingId, config, held });
    if (settled.ok) return settled;
    return {
      ok: false,
      refusals: settled.refusals.map((r) => ({ ...r, path: `/target${r.path}` })),
    };
  },

  async afterWrite({ bindingId, projectId, connectionId, provider, role, config, created }) {
    let effects: Record<string, unknown> = {};
    if (created) {
      effects = (await getAdapter(provider)?.onBindingCreated?.({ projectId, role, config })) ?? {};
      const pair = await findBindingWithConnectionById(bindingId);
      if (pair) effects = { ...effects, health: await runInitialHealthcheck(pair) };
    }
    await announceIntegrationChanged(projectId, { bindingId, connectionId });
    notifyConnectionChanged(provider, connectionId);
    return effects;
  },
};
