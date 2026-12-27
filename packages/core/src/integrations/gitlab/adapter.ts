import type { InboundRefusalCode } from '@forge/contracts/integrations';
import { type Said, say, sayEn, verbatim } from '@forge/contracts/said';
import { guardedFetch } from '../../lib/public-egress.js';
import {
  type AdapterContext,
  applyClaimedInbound,
  declareIntegration,
  forgeReads,
  type HealthCheckResult,
  healthOf,
  type InboundDispatchInput,
  type InboundDispatchResult,
  type InboundFact,
  type IntegrationAdapterMethods,
  inboundWebhookUrl,
  isPreviousCredentialValid,
  recordHealth,
  recordRefusedInbound,
  refusedInbound,
  resolveApiBaseUrl,
  sameEndpoint,
  thrownSaid,
  updateBindingHealth,
} from '../index.js';
import { sourceHostMismatch } from '../source-host/index.js';
import { heldUntil, holdAfter429 } from './cooldown.js';
import { gitlabCaller, logGitLabCall, logGitLabHeld } from './egress.js';
import { gitlabGitCredential } from './git-credential.js';
import { GITLAB_BINDING_CONFIG_KEYS, gitlabConfigBase, gitlabSecretsSchema } from './schemas.js';
import { gitlabSourceHost } from './source-host.js';
import {
  GITLAB_DEFAULT_BASE_URL,
  type GitLabConfig,
  type GitLabSecrets,
  gitlabHostOf,
} from './types.js';
import { handleGitLabEvent } from './webhook.js';

const PROBE_TIMEOUT_MS = 10_000;

/** The events a GitLab hook must send for Forge to see the lifecycle, by GitLab's own field names. */
const NEEDED_HOOK_EVENTS = ['push_events', 'merge_requests_events', 'pipeline_events'] as const;

interface HookBody {
  url?: string;
  push_events?: boolean;
  merge_requests_events?: boolean;
  pipeline_events?: boolean;
}

type Probe = { ok: true; body: unknown } | { ok: false; status: number };

async function probe(base: string, path: string, token: string): Promise<Probe> {
  const caller = gitlabCaller();
  const host = new URL(base).host;
  // the wait GitLab named on a 429 holds this probe too (`cooldown.ts`): it answers 429 unsent
  const held = heldUntil(host, token);
  if (held) {
    logGitLabHeld({ caller: `health-probe (${caller})`, host, method: 'GET', path, until: held });
    return { ok: false, status: 429 };
  }
  const started = Date.now();
  const res = await guardedFetch(`${base}/api/v4${path}`, {
    headers: { 'PRIVATE-TOKEN': token, Accept: 'application/json' },
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  logGitLabCall({
    caller: `health-probe (${caller})`,
    host,
    method: 'GET',
    path,
    status: res.status,
    ms: Date.now() - started,
    headers: res.headers,
    ...(res.status === 429 ? { body: await res.clone().text() } : {}),
  });
  if (res.status === 429) holdAfter429(host, token, res.headers);
  if (!res.ok) return { ok: false, status: res.status };
  return { ok: true, body: await res.json() };
}

async function expectedHookUrl(projectId: string): Promise<string | null> {
  const slug = await forgeReads().projectSlug(projectId);
  const apiBase = resolveApiBaseUrl();
  return apiBase && slug ? inboundWebhookUrl(apiBase, slug) : null;
}

/**
 * Whether the project's GitLab hooks hold Forge's own, stored as the answer on the binding: the hooks
 * are the bound project's, and one token may reach several projects bound from several Forge
 * projects, so the observation of one is never another's (ISS-983).
 *
 * Only the hook calling this project's own inbound URL is Forge's. Any other hook on the list belongs
 * to someone else (a deploy hook with its secret in the query, a chat notifier) and is never judged,
 * stored or said: with no hook of Forge's the answer is that it is missing, naming where it must call.
 */
async function observeHooks(
  ctx: AdapterContext<GitLabConfig, GitLabSecrets>,
  base: string,
  path: string,
  token: string,
): Promise<Said | null> {
  const observedAt = new Date().toISOString();
  const hooks = await probe(base, `${path}/hooks`, token);
  if (!hooks.ok) {
    const readError = say('integrations.health.gitlab.hooksUnread', {
      status: String(hooks.status),
    });
    await updateBindingHealth(ctx.bindingId, {
      inboundEndpointObserved: { url: null, active: null, observedAt, readError: sayEn(readError) },
    });
    return readError;
  }
  const list = Array.isArray(hooks.body) ? (hooks.body as HookBody[]) : [];
  const expected = await expectedHookUrl(ctx.projectId);
  const hook =
    expected === null
      ? null
      : (list.find((h) => typeof h.url === 'string' && sameEndpoint(h.url, expected)) ?? null);
  await updateBindingHealth(ctx.bindingId, {
    inboundEndpointObserved: {
      url: hook ? expected : null,
      active: hook ? true : null,
      observedAt,
    },
  });
  if (!hook || expected === null) {
    return say('integrations.health.gitlab.noHook', {
      url: expected === null ? say('integrations.health.gitlab.hookPath') : verbatim(expected),
    });
  }
  const missing = NEEDED_HOOK_EVENTS.filter((e) => hook[e] !== true);
  return missing.length > 0
    ? say('integrations.health.gitlab.hookMissing', { url: expected, events: missing.join(', ') })
    : null;
}

const gitlabAdapterMethods: IntegrationAdapterMethods<GitLabConfig, GitLabSecrets> = {
  inboundSecretHome: "the GitLab project's webhook (Settings → Webhooks), as its Secret token",
  verifyBindingTarget: ({ projectId, connection, config }) =>
    sourceHostMismatch({
      projectId,
      provider: 'gitlab',
      host: gitlabHostOf({ ...((connection.config ?? {}) as Record<string, unknown>), ...config }),
    }),

  healthReadsBinding: true,

  /**
   * What the token is (recognised, its scope, the host answering) is the connection's; whether the
   * bound project is seen and holds Forge's hook is this binding's alone (ISS-983).
   */
  async healthcheck(ctx): Promise<HealthCheckResult> {
    /** The credential failed, or the host did not answer: every binding of the connection reads it. */
    const credential = async (status: HealthCheckResult['status'], says: Said) => {
      await recordHealth(ctx, { connection: { status, detail: says } });
      return healthOf(status, says);
    };
    /** The credential held; what the check found of this binding's own project is its own. */
    const target = async (
      status: HealthCheckResult['status'],
      says?: Said,
      diagnostics?: Record<string, unknown>,
    ) => {
      await recordHealth(ctx, {
        connection: { status: 'ok', detail: null },
        binding: { status, detail: says ?? null },
      });
      return healthOf(status, says, diagnostics);
    };
    const base = (ctx.config?.baseUrl ?? GITLAB_DEFAULT_BASE_URL).replace(/\/+$/, '');
    const primary = ctx.secrets?.token;
    if (!primary) return credential('error', say('integrations.health.gitlab.noToken'));
    const { projectPath, projectId } = ctx.config ?? {};
    const path = projectPath
      ? `/projects/${encodeURIComponent(projectPath)}`
      : projectId
        ? `/projects/${projectId}`
        : '/user';

    try {
      let token = primary;
      let read = await probe(base, path, token);
      const previous = ctx.secrets?.previousToken;
      if (!read.ok && read.status === 401 && previous && isPreviousCredentialValid(ctx.secrets)) {
        token = previous;
        read = await probe(base, path, token);
      }
      if (!read.ok) {
        if (read.status === 401)
          return credential(
            'needs_reauth',
            say('integrations.health.gitlab.unrecognised', { path }),
          );
        if (read.status === 403) {
          return credential(
            'needs_scope',
            say('integrations.health.gitlab.needsScope', { path, scope: 'api' }),
          );
        }
        if (read.status === 404) {
          return target(
            'error',
            say('integrations.health.gitlab.notVisible', {
              project: String(projectPath ?? projectId),
              base,
            }),
          );
        }
        return credential(
          'error',
          say('integrations.health.gitlab.http', { status: String(read.status), path }),
        );
      }
      if (path === '/user') {
        const user = read.body as { username?: string };
        return target(
          'error',
          say('integrations.health.gitlab.noProject', {
            user: user.username
              ? verbatim(user.username)
              : say('integrations.health.gitlab.unnamedUser'),
          }),
        );
      }
      const project = read.body as { path_with_namespace?: string; default_branch?: string };
      const fault = await observeHooks(ctx, base, path, token);
      const diagnostics = {
        repository: project.path_with_namespace,
        defaultBranch: project.default_branch,
      };
      if (fault) return target('degraded', fault, diagnostics);
      return target('ok', undefined, diagnostics);
    } catch (err) {
      return credential('error', thrownSaid(err));
    }
  },

  async handleInbound(ctx, input: InboundDispatchInput): Promise<InboundDispatchResult> {
    const eventType = input.headers['x-gitlab-event'];
    const payload = (input.payload ?? {}) as {
      project?: { path_with_namespace?: string; id?: number };
    };
    const uuid = input.headers['x-gitlab-event-uuid'] ?? input.headers['x-gitlab-webhook-uuid'];
    const refuseRecorded = async (
      code: InboundRefusalCode,
      detail: string,
      path: string,
    ): Promise<never> => {
      const deliveryId = await recordRefusedInbound({
        bindingId: ctx.bindingId,
        eventName: eventType ?? 'unknown',
        payload,
        requestId: uuid,
        code,
        detail,
      });
      throw refusedInbound(code, detail, deliveryId, path);
    };
    if (!eventType) {
      return refuseRecorded(
        'WEBHOOK_EVENT_MISSING',
        'gitlab webhook: the x-gitlab-event header is missing, so there is no event to apply',
        '',
      );
    }
    const arrived = payload.project?.path_with_namespace;
    const expected = ctx.config?.projectPath;
    if (arrived && expected && arrived.toLowerCase() !== expected.toLowerCase()) {
      return refuseRecorded(
        'WEBHOOK_FOREIGN_REPOSITORY',
        `gitlab webhook: delivery is for ${arrived}, this binding is ${expected}`,
        '/project/path_with_namespace',
      );
    }
    const facts: InboundFact[] = [];
    const { deliveryId, result } = await applyClaimedInbound(
      {
        bindingId: ctx.bindingId,
        eventName: eventType,
        payload,
        ...(uuid ? { requestId: uuid } : {}),
      },
      () =>
        handleGitLabEvent(
          {
            projectId: ctx.projectId,
            bindingId: ctx.bindingId,
            config: ctx.config ?? {},
            secrets: ctx.secrets ?? {},
            facts,
          },
          eventType,
          payload,
        ),
      (tx) => input.emitFacts(tx, facts),
    );
    return {
      deliveryId,
      actions: result?.actions ?? 0,
      ...(result?.refusal ? { refusal: result.refusal } : {}),
    };
  },
};

/**
 * GitLab's declaration (ISS-50): a GitLab project as the source host a project's whole lifecycle
 * runs on — change requests, merges, the push that lands them, the pipeline that gates them — and
 * the relay its runners' git goes through, so a box never holds the connection's token (REQ-73 BC-5).
 */
export const gitlabIntegration = declareIntegration<GitLabConfig, GitLabSecrets>({
  provider: 'gitlab',
  capabilities: {
    // Merging is `POST /api/issues/:id/merge-pull-request` (`source-host/merge.ts`), never an
    // outbound verb, so nothing dispatches through this adapter.
    canDispatch: false,
    canReceiveWebhook: true,
    // A GitLab project hook calls on every push, merge request and pipeline: a live binding that has
    // recorded nothing is a pipe that is not carrying.
    inboundUnprompted: true,
    canDeploy: false,
    liveConfirmGate: false,
    hasDeliveryLog: true,
    multiBinding: false,
    webhookHeader: 'x-gitlab-event',
    webhookSignatureHeader: 'x-gitlab-token',
    webhookVerification: 'shared-token',
    agentPath: {
      kind: 'core-mediated',
      routes: [
        '/api/projects/:id/integrations/source/change-requests',
        '/api/projects/:id/integrations/source/checks',
        '/api/projects/:id/integrations/source/commits',
        '/api/projects/:id/integrations/source/branches',
      ],
    },
  },
  schemas: {
    connectionConfig: gitlabConfigBase,
    connectionPatchConfig: gitlabConfigBase.partial(),
    bindingConfig: gitlabConfigBase,
    patchConfig: gitlabConfigBase.partial(),
    secrets: gitlabSecretsSchema,
    patchSecrets: gitlabSecretsSchema.partial(),
    primaryCredentialField: 'token',
    previousCredentialField: 'previousToken',
    independentSecretFields: [],
    bindingConfigKeys: GITLAB_BINDING_CONFIG_KEYS,
  },
  usage: {
    hint: "Read and write merge requests at `/api/projects/:id/integrations/source/…` — a commit's or a branch's pipelines (`commits/:sha/checks`, `branches/:ref/checks`), a merge request with its description (`GET change-requests/:number`; its source branch reads as `headRef`, its target as `baseRef`), a diff, a pipeline's jobs then a failed job's trace (a check's id is its pipeline's: list `checks/:checkId/jobs` first, then read `checks/:jobId/log` by a job id it names), a note, a new merge request, an edit or a close (`PATCH change-requests/:number`, `…/close`), Forge's record of one re-read (`…/refresh`, for a binding no webhook reaches), reviewers, an approval. Never `glab`: Forge holds the token. Nothing there merges: the merge is `POST /api/issues/:id/merge-pull-request { pullRequest }`, a step of a release cut naming its issues and approved.",
  },
  presentation: {
    label: 'GitLab',
    alwaysEnvironmentKeyed: false,
    neverCheckedDetail: say('integrations.detail.neverGitlab'),
    cardMeta: (config) => ({
      host: gitlabHostOf(config),
      ...(typeof config.projectPath === 'string' ? { projectPath: config.projectPath } : {}),
    }),
  },
  adapter: gitlabAdapterMethods,
  sourceHost: gitlabSourceHost,
  gitCredential: gitlabGitCredential,
});
