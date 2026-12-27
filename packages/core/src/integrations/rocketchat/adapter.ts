/**
 * ISS-604 (P2b) — Rocket.Chat integration adapter (connection-only archetype).
 *
 * Stores the bot credential + server URL as a standard integration connection
 * so it's created/rotated/health-checked through the same machinery as
 * coolify/sentry. It does NOT dispatch or receive webhooks — the bot-user DDP
 * connection (P2c) reads the connection out-of-band. `healthcheck` verifies the
 * credential against `GET /api/v1/me`, powering the test-connection UI.
 */

import { type Said, say } from '@forge/contracts/said';
import { guardedFetch } from '../../lib/public-egress.js';
import {
  type AdapterContext,
  declareIntegration,
  type HealthCheckResult,
  healthOf,
  type IntegrationAdapterMethods,
  thrownSaid,
  updateConnection,
} from '../index.js';
import {
  ROCKETCHAT_BINDING_CONFIG_KEYS,
  rocketchatConfigBase,
  rocketchatSecretsSchema,
} from './schemas.js';
import { settleSupportRoom, verifySupportGrant } from './support-binding.js';
import type { RocketChatConfig, RocketChatSecrets } from './types.js';

const PROBE_TIMEOUT_MS = 8000;

const unsupported = (op: string): never => {
  throw new Error(`rocketchat: ${op} is not supported (connection-only provider)`);
};

const rocketChatAdapterMethods: IntegrationAdapterMethods<RocketChatConfig, RocketChatSecrets> = {
  settleBindingConfig: settleSupportRoom,
  verifyBindingTarget: verifySupportGrant,

  onConnectionChanged: (connectionId) => {
    void import('./connection-manager.js')
      .then((m) => m.requestRocketChatReload(connectionId))
      .catch(() => {});
  },

  async healthcheck(
    ctx: AdapterContext<RocketChatConfig, RocketChatSecrets>,
  ): Promise<HealthCheckResult> {
    const serverUrl = ctx.config?.serverUrl?.replace(/\/+$/, '');
    const { authToken, userId } = ctx.secrets ?? {};

    const fail = async (status: HealthCheckResult['status'], says: Said) => {
      await updateConnection(ctx.connectionId, {
        lastHealthStatus: status,
        lastHealthAt: new Date(),
      });
      return healthOf(status, says);
    };

    if (!serverUrl) return fail('error', say('integrations.health.rocketchat.noServer'));
    if (!authToken || !userId) return fail('error', say('integrations.health.rocketchat.noBot'));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      const res = await guardedFetch(`${serverUrl}/api/v1/me`, {
        headers: { 'X-Auth-Token': authToken, 'X-User-Id': userId, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (res.status === 401 || res.status === 403) {
        return fail(
          'needs_reauth',
          say('integrations.health.rocketchat.rejected', { status: String(res.status) }),
        );
      }
      if (!res.ok) {
        return fail(
          'error',
          say('integrations.health.rocketchat.http', { status: String(res.status) }),
        );
      }
      const body = (await res.json()) as { success?: boolean; username?: string };
      if (!body?.success && !body?.username) {
        return fail('error', say('integrations.health.rocketchat.notOk'));
      }
      await updateConnection(ctx.connectionId, {
        lastHealthStatus: 'ok',
        lastHealthAt: new Date(),
      });
      return { status: 'ok', diagnostics: { username: body.username, serverUrl } };
    } catch (err) {
      return fail('error', thrownSaid(err));
    } finally {
      clearTimeout(timer);
    }
  },

  handleInbound: () => unsupported('handleInbound'),
};

/**
 * Rocket.Chat's declaration. No agent path at all: the bot posts on the project's behalf through
 * core's own delivery path, and there is nothing here for an agent to call, so the grant column on
 * a rocketchat binding is inert and no screen offers it a control.
 */
export const rocketchatIntegration = declareIntegration<RocketChatConfig, RocketChatSecrets>({
  provider: 'rocketchat',
  capabilities: {
    canDispatch: false,
    canReceiveWebhook: false,
    inboundUnprompted: false,
    canDeploy: false,
    liveConfirmGate: false,
    hasDeliveryLog: false,
    multiBinding: false,
    agentPath: { kind: 'none' },
  },
  schemas: {
    connectionConfig: rocketchatConfigBase,
    connectionPatchConfig: rocketchatConfigBase.partial(),
    bindingConfig: rocketchatConfigBase,
    patchConfig: rocketchatConfigBase.partial(),
    secrets: rocketchatSecretsSchema,
    patchSecrets: rocketchatSecretsSchema.partial(),
    primaryCredentialField: 'authToken',
    previousCredentialField: 'previousAuthToken',
    independentSecretFields: ['userId'],
    bindingConfigKeys: ROCKETCHAT_BINDING_CONFIG_KEYS,
  },
  usage: null,
  presentation: {
    label: 'Rocket.Chat',
    alwaysEnvironmentKeyed: false,
    neverCheckedDetail: say('integrations.detail.neverTested'),
    cardMeta: (config) => {
      const cfg = config as { serverUrl?: string; rids?: string[] };
      return { serverUrl: cfg.serverUrl ?? null, rids: cfg.rids ?? null };
    },
  },
  adapter: rocketChatAdapterMethods,
});
