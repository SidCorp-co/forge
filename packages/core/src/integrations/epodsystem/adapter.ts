import { say, sayEn } from '@forge/contracts/said';
import { logger } from '../../lib/logger.js';
import {
  declareIntegration,
  findConnectionById,
  type HealthCheckResult,
  healthOf,
  type IntegrationAdapterMethods,
  isPreviousCredentialValid,
  thrownSaid,
  updateConnection,
} from '../index.js';
import { epodsystemGraphqlBase } from './endpoints.js';
import { buildEpodsystemMcpEntry } from './resolver.js';
import {
  EPODSYSTEM_BINDING_CONFIG_KEYS,
  epodsystemConfigBase,
  epodsystemSecretsSchema,
} from './schemas.js';
import { epodsystemStorefrontTarget } from './target.js';
import type {
  ApiKeyContextResponse,
  EpodsystemConfig,
  EpodsystemSecrets,
  StoreContextResponse,
} from './types.js';

const CONTEXT_TIMEOUT_MS = 15_000;

// Validates the key + resolves org/scopes/store. NEVER selects or echoes the
// key. `apiKeyContext` exposes org + scopes + a `stores` list (snake_case);
// ISS-387 is one-store-per-project, so we read `stores[0]`.
const API_KEY_CONTEXT_QUERY =
  'query ForgeApiKeyContext { apiKeyContext { organization_id scopes stores { id slug name commerce_enabled active_theme_id } } }';

const STORE_CONTEXT_QUERY =
  'query ForgeStoreContext($sid: ID!) { storeThemes(store_id: $sid) { id name role is_active } storeDomains(store_id: $sid) { domain is_primary } }';

const notSupported = (op: string): never => {
  // Epodsystem is MCP-injection-only; no webhook/dispatch surface exists.
  throw new Error(`epodsystem: ${op} is not supported (MCP-injection-only provider)`);
};

/** POST a GraphQL document with the bearer key under a shared timeout. */
async function gqlPost(
  url: string,
  apiKey: string,
  query: string,
  variables?: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; json: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONTEXT_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(variables ? { query, variables } : { query }),
      signal: controller.signal,
    });
    const json = res.ok ? await res.json() : null;
    return { ok: res.ok, status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

const epodsystemAdapterMethods: IntegrationAdapterMethods<EpodsystemConfig, EpodsystemSecrets> = {
  async healthcheck(ctx): Promise<HealthCheckResult> {
    const apiKey = ctx.secrets?.apiKey;
    if (!apiKey) {
      await updateConnection(ctx.connectionId, {
        lastHealthStatus: 'error',
        lastHealthAt: new Date(),
      });
      return healthOf('error', say('integrations.health.epodsystem.noKey'));
    }

    // The endpoint is fixed platform config (EPODSYSTEM_ENDPOINT env, default
    // the prod admin host) — not per-store, not user-supplied. The crmk_ key
    // resolves the org/store on its own.
    const url = epodsystemGraphqlBase();

    // One probe with a given key. Treats both an HTTP 401/403 and a 200 + GraphQL
    // `errors[]` (the platform's resolver-layer auth rejection) as `unauthorized`
    // so the rotation-window fallback covers both shapes (ISS-405).
    type ProbeResult =
      | { kind: 'ok'; body: ApiKeyContextResponse }
      | { kind: 'unauthorized'; status: number }
      | { kind: 'http-error'; status: number };
    async function probeApiKeyContext(key: string): Promise<ProbeResult> {
      const probe = await gqlPost(url, key, API_KEY_CONTEXT_QUERY);
      if (!probe.ok) {
        if (probe.status === 401 || probe.status === 403) {
          return { kind: 'unauthorized', status: probe.status };
        }
        return { kind: 'http-error', status: probe.status };
      }
      const body = probe.json as ApiKeyContextResponse;
      if (body.errors && body.errors.length > 0) {
        return { kind: 'unauthorized', status: 200 };
      }
      return { kind: 'ok', body };
    }

    try {
      let result = await probeApiKeyContext(apiKey);
      // If the primary key is rejected AND a retained previous key is still
      // inside the rotation window, retry once with it. Mirrors
      // coolify/client.ts:50-79 and the dual-token PATCH path.
      let activeKey = apiKey;
      if (
        result.kind === 'unauthorized' &&
        ctx.secrets.previousApiKey &&
        isPreviousCredentialValid(ctx.secrets)
      ) {
        result = await probeApiKeyContext(ctx.secrets.previousApiKey);
        if (result.kind === 'ok') activeKey = ctx.secrets.previousApiKey;
      }

      if (result.kind !== 'ok') {
        // unauthorized (HTTP 401/403 OR a 200 + GraphQL errors[] auth rejection)
        // = key rejected even after the ISS-405 previous-key retry above, so the
        // operator must re-enter it → needs_reauth (ISS-409). A non-auth HTTP
        // error stays a generic error.
        const healthStatus = result.kind === 'unauthorized' ? 'needs_reauth' : 'error';
        await updateConnection(ctx.connectionId, {
          lastHealthStatus: healthStatus,
          lastHealthAt: new Date(),
        });
        if (result.kind === 'unauthorized') {
          return healthOf(
            healthStatus,
            say('integrations.health.epodsystem.invalidKey'),
            result.status === 200 ? undefined : { httpStatus: result.status },
          );
        }
        return healthOf(
          'error',
          say('integrations.health.epodsystem.http', { status: String(result.status) }),
          { httpStatus: result.status },
        );
      }

      const body = result.body;
      const apiCtx = body.data?.apiKeyContext;
      // One-store-per-project (ISS-387): take the first store. A valid key with
      // no store yet leaves `store` undefined → key-valid, identity unresolved.
      const store = apiCtx?.stores?.[0];
      const orgId = apiCtx?.organization_id ?? null;
      const scopes = Array.isArray(apiCtx?.scopes) ? apiCtx.scopes : null;

      let themeName: string | null = null;
      let domain: string | null = null;
      if (store?.id != null) {
        try {
          const enrich = await gqlPost(url, activeKey, STORE_CONTEXT_QUERY, {
            sid: String(store.id),
          });
          if (enrich.ok) {
            const ed = (enrich.json as StoreContextResponse).data;
            const themes = ed?.storeThemes ?? [];
            const active =
              themes.find((t) => String(t.id) === String(store.active_theme_id)) ??
              themes.find((t) => t.role === 'main') ??
              null;
            themeName = active?.name ?? null;
            const domains = ed?.storeDomains ?? [];
            domain = (domains.find((d) => d.is_primary) ?? domains[0])?.domain ?? null;
          }
        } catch (err) {
          // Enrichment is non-fatal; log without the key.
          logger.warn(
            {
              connectionId: ctx.connectionId,
              bindingId: ctx.bindingId,
              err: err instanceof Error ? err.message : 'unknown',
            },
            'epodsystem: healthcheck enrichment failed (non-fatal)',
          );
        }
      }

      const connection = await findConnectionById(ctx.connectionId);
      const resolved: Record<string, unknown> = {
        ...((connection?.config ?? {}) as Record<string, unknown>),
      };
      if (orgId != null) resolved.orgId = orgId;
      if (scopes != null) resolved.scopes = scopes;
      if (store?.slug != null) resolved.storeSlug = store.slug;
      if (store?.name != null) resolved.storeName = store.name;
      if (store?.id != null) resolved.storeId = String(store.id);
      if (store?.active_theme_id != null) resolved.themeId = String(store.active_theme_id);
      if (themeName != null) resolved.themeName = themeName;
      if (store?.commerce_enabled != null) resolved.commerceEnabled = store.commerce_enabled;
      if (domain != null) resolved.domain = domain;
      await updateConnection(ctx.connectionId, {
        config: resolved,
        lastHealthStatus: 'ok',
        lastHealthAt: new Date(),
      });
      return healthOf(
        'ok',
        store?.name
          ? say('integrations.health.connectedTo', { name: store.name })
          : say('integrations.health.epodsystem.valid'),
        // Only non-secret store identity — never the key.
        {
          orgId,
          scopes,
          storeId: store?.id != null ? String(store.id) : null,
          storeSlug: store?.slug ?? null,
          storeName: store?.name ?? null,
          themeId: store?.active_theme_id != null ? String(store.active_theme_id) : null,
          themeName,
          commerceEnabled: store?.commerce_enabled ?? null,
          domain,
        },
      );
    } catch (err) {
      const said = thrownSaid(err, true);
      await updateConnection(ctx.connectionId, {
        lastHealthStatus: 'error',
        lastHealthAt: new Date(),
      });
      logger.warn(
        { connectionId: ctx.connectionId, bindingId: ctx.bindingId, err: sayEn(said) },
        'epodsystem: healthcheck failed',
      );
      return healthOf('error', said);
    }
  },

  async handleInbound() {
    return notSupported('handleInbound');
  },
};

/**
 * Epodsystem's declaration. `direct-mcp`: the run's MCP config names Forge's relay, which adds the `crmk_` key (REQ-21 BC-2).
 *
 * `routes` is empty although core answers `GET /api/projects/:id/integrations/storefront/target` from
 * the same binding, and that is deliberate — the route REPORTS the grant rather than being gated by it. Gating it would close a
 * read of the store's own non-secret context that is open today, and the grant is binary, so there
 * is no way to close the credential half and leave the context half open.
 */
export const epodsystemIntegration = declareIntegration<EpodsystemConfig, EpodsystemSecrets>({
  provider: 'epodsystem',
  capabilities: {
    canDispatch: false,
    canReceiveWebhook: false,
    inboundUnprompted: false,
    // A storefront IS somewhere Forge deploys to: its preview is the draft theme and its live is
    // the published one, which is why three fleet storefronts carry one binding on both stages.
    canDeploy: true,
    liveConfirmGate: false,
    hasDeliveryLog: false,
    multiBinding: true,
    agentPath: {
      kind: 'direct-mcp',
      egressSurface: 'integration.credential',
      routes: [],
      serverName: 'epodsystem',
      previewSecrets: { apiKey: '[redacted]' },
      justification:
        'The storefront shop tools are the Epodsystem MCP server itself, authenticated by the store key. Forge has no API of its own in front of the theme and product surface, so Forge relays each MCP call of a run to it (/api/mcp-relay) and adds the key itself; the run holds only a relay ticket.',
      buildEntry: (config, secrets) => {
        const apiKey = secrets.apiKey;
        if (typeof apiKey !== 'string' || apiKey.length === 0) return null;
        return buildEpodsystemMcpEntry(config as EpodsystemConfig, apiKey);
      },
    },
  },
  schemas: {
    connectionConfig: epodsystemConfigBase,
    connectionPatchConfig: epodsystemConfigBase.partial(),
    bindingConfig: epodsystemConfigBase,
    patchConfig: epodsystemConfigBase.partial(),
    secrets: epodsystemSecretsSchema,
    patchSecrets: epodsystemSecretsSchema.partial(),
    primaryCredentialField: 'apiKey',
    previousCredentialField: 'previousApiKey',
    independentSecretFields: [],
    bindingConfigKeys: EPODSYSTEM_BINDING_CONFIG_KEYS,
  },
  usage: {
    hint: 'Read store + theme context at `GET /api/projects/:id/integrations/storefront/target` and customize the storefront via the `mcp__epodsystem__*` shop tools. Always build on the DRAFT theme; publishing promotes draft to main. An argument too large for a tool call (an app bundle) goes by `forge-runner relay <server> <tool> -f <name>=@<file>`, on your pane's own ticket.',
  },
  presentation: {
    label: 'Epodsystem',
    alwaysEnvironmentKeyed: false,
    neverCheckedDetail: say('integrations.detail.neverTested'),
    cardMeta: (config) => {
      const cfg = config as { storeSlug?: string; storeName?: string };
      return { storeSlug: cfg.storeSlug ?? null, storeName: cfg.storeName ?? null };
    },
  },
  adapter: epodsystemAdapterMethods,
  storefrontTarget: epodsystemStorefrontTarget,
});
