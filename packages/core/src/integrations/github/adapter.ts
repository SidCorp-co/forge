import type { InboundRefusalCode } from '@forge/contracts/integrations';
import { type Said, say, verbatim } from '@forge/contracts/said';
import type { BindingRole } from '../../db/schema.js';
import {
  type AdapterContext,
  applyClaimedInbound,
  declareIntegration,
  type HealthCheckResult,
  healthOf,
  type InboundDispatchInput,
  type InboundDispatchResult,
  type InboundFact,
  type IntegrationAdapterMethods,
  recordHealth,
  recordRefusedInbound,
  refusedInbound,
  thrownSaid,
  updateConnection,
} from '../index.js';
import { sourceHostMismatch } from '../source-host/index.js';
import { compareBoundRepository } from './bind-effects.js';
import { installationRefusals } from './binding-installation.js';
import { githubGitCredential } from './git-credential.js';
import { readAppHookConfig } from './hook-config.js';
import { checkInstallationGrant } from './installation-permissions.js';
import {
  GitHubAuthError,
  installationOctokit,
  mintInstallationToken,
  responseOf,
} from './octokit.js';
import { type GitHubEventPayload, handleGitHubEvent } from './projection-events.js';
import {
  GITHUB_BINDING_CONFIG_KEYS,
  githubConfigBase,
  githubConnectionConfig,
  githubSecretsSchema,
} from './schemas.js';
import { githubHostOf, githubSourceHost } from './source-host.js';
import type { GitHubConfig, GitHubSecrets } from './types.js';

const PROBE_TIMEOUT_MS = 8000;

/**
 * Where GitHub is addressed for this App, stored as the ANSWER rather than as a verdict on it.
 *
 * ISS-1140: the App can be called OUT to and still be calling nothing IN. The observation is the
 * App's, so it stays on the connection; the fault it yields names the binding's repository and is
 * recorded on the binding with the rest of what the check found of it (ISS-983). Whether that one
 * address is the one a given BINDING needs is a per-binding question made at read time against
 * this stored observation.
 */
async function observeInboundEndpoint(
  connectionId: string,
  args: { appId: string; privateKey: string; repository: string; apiBaseUrl?: string },
): Promise<{ fault: Said | null; url: string | null }> {
  const hook = await readAppHookConfig({
    appId: args.appId,
    privateKey: args.privateKey,
    ...(args.apiBaseUrl ? { apiBaseUrl: args.apiBaseUrl } : {}),
  });
  const observedAt = new Date().toISOString();
  if (!hook.read) {
    await updateConnection(connectionId, {
      inboundEndpointObserved: { url: null, active: null, observedAt, readError: hook.reason },
    });
    // the hook reader's own sentence, carried as it wrote it
    return { fault: verbatim(hook.reason), url: null };
  }
  await updateConnection(connectionId, {
    inboundEndpointObserved: { url: hook.url, active: hook.active, observedAt },
  });
  if (hook.url === null || hook.url === '') {
    return {
      fault: say('integrations.health.github.noWebhook', { repository: args.repository }),
      url: null,
    };
  }
  if (hook.active === false) {
    return {
      fault: say('integrations.health.github.webhookOff', {
        repository: args.repository,
        url: hook.url,
      }),
      url: hook.url,
    };
  }
  return { fault: null, url: hook.url };
}

type InstallationCred = Parameters<typeof installationOctokit>[0];

/** Read the bound repository as the installation; an HTTP refusal is told in the operator's terms. */
async function readRepository(
  cred: InstallationCred,
  owner: string,
  repo: string,
): Promise<{ body: { full_name?: string; default_branch?: string } } | { refused: Said }> {
  try {
    const res = await installationOctokit(cred).request({
      method: 'GET',
      url: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      request: { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) },
    });
    return { body: res.data as { full_name?: string; default_branch?: string } };
  } catch (err) {
    const status = responseOf(err)?.status;
    if (status === undefined) throw err;
    if (status === 403) {
      return {
        refused: say('integrations.health.github.notPermitted', { repository: `${owner}/${repo}` }),
      };
    }
    if (status === 404) {
      return {
        refused: say('integrations.health.github.notAmong', { repository: `${owner}/${repo}` }),
      };
    }
    return { refused: say('integrations.health.github.http', { status: String(status) }) };
  }
}

/**
 * What the installation is not allowed to do that Forge's code asks of it (ISS-1153): an App
 * granted less answered every probe above and reported `ok` while it could not merge. It is
 * collected beside the webhook fault rather than returned first, so one probe names both.
 */
async function grantShortfall(
  args: Parameters<typeof checkInstallationGrant>[0],
): Promise<Said | null> {
  const grant = await checkInstallationGrant(args);
  // the grant reader's own sentences, carried as it wrote them
  const said =
    grant.kind === 'unread' ? grant.reason : grant.kind === 'short' ? grant.message : null;
  return said === null ? null : verbatim(said);
}

const githubAdapterMethods: IntegrationAdapterMethods<GitHubConfig, GitHubSecrets> = {
  inboundSecretField: 'webhookSecret',
  inboundSecretHome:
    "the GitHub App's settings (Developer settings → GitHub Apps → the App → Webhook), as its Webhook secret",
  verifyBindingTarget: async ({ projectId, connection, config, held }) => [
    ...(await sourceHostMismatch({
      projectId,
      provider: 'github',
      host: githubHostOf({ ...((connection.config ?? {}) as Record<string, unknown>), ...config }),
    })),
    ...(await installationRefusals({ projectId, connection, config, held })),
  ],
  onBindingCreated: async ({ projectId, role, config }) => ({
    repository: await compareBoundRepository({
      projectId,
      role: role as BindingRole,
      config: config as GitHubConfig,
    }),
  }),

  healthReadsBinding: true,

  /**
   * The App's credential is the connection's: every binding of it reads a key GitHub refuses alike.
   * The installation, the repository, the App's hook as this repository needs it and what the
   * installation is granted are what the check found of this binding, recorded on it alone
   * (ISS-983): one App serves many projects' repositories.
   */
  async healthcheck(ctx: AdapterContext<GitHubConfig, GitHubSecrets>): Promise<HealthCheckResult> {
    const { owner, repo, installationId } = ctx.config ?? {};
    const { appId, privateKey } = ctx.secrets ?? {};
    // The sentence goes beside the status (ISS-1140): a verdict with no why leaves the operator
    // reading `error` an hour later with nothing to act on.
    const credential = async (status: HealthCheckResult['status'], says: Said) => {
      await recordHealth(ctx, { connection: { status, detail: says } });
      return healthOf(status, says);
    };
    const target = async (status: HealthCheckResult['status'], says?: Said) => {
      await recordHealth(ctx, {
        connection: { status: 'ok', detail: null },
        binding: { status, detail: says ?? null },
      });
      return healthOf(status, says);
    };
    /** The binding names nothing to ask GitHub about: the credential was not tried. */
    const unnamed = async (says: Said) => {
      await recordHealth(ctx, { binding: { status: 'error', detail: says } });
      return healthOf('error', says);
    };
    if (!appId || !privateKey)
      return credential('error', say('integrations.health.github.noCredential'));
    if (!installationId) return unnamed(say('integrations.health.github.notInstalled'));
    if (!owner || !repo) return unnamed(say('integrations.health.github.noRepo'));

    const apiBase = ctx.config?.apiBaseUrl ? { apiBaseUrl: ctx.config.apiBaseUrl } : {};
    const repository = `${owner}/${repo}`;
    try {
      const cred = { appId, privateKey, installationId, ...apiBase };
      await mintInstallationToken(cred);
      const read = await readRepository(cred, owner, repo);
      if ('refused' in read) return target('error', read.refused);
      const inbound = await observeInboundEndpoint(ctx.connectionId, {
        appId,
        privateKey,
        repository,
        ...apiBase,
      });
      const faults = [inbound.fault, await grantShortfall({ ...cred, repository })].filter(
        (f): f is Said => f !== null,
      );
      const [first, second] = faults;
      if (first) {
        return target(
          'degraded',
          second ? say('integrations.health.both', { first, second }) : first,
        );
      }
      await target('ok');
      return {
        status: 'ok',
        diagnostics: {
          repository: read.body.full_name,
          defaultBranch: read.body.default_branch,
          installationId,
          webhookUrl: inbound.url,
        },
      };
    } catch (err) {
      if (err instanceof GitHubAuthError) {
        // GitHub refusing the App's own key is the credential's; refusing a token for this
        // installation (gone, suspended) is this binding's installation
        return err.status === 401
          ? credential('needs_reauth', verbatim(err.message))
          : target('error', verbatim(err.message));
      }
      return credential('error', thrownSaid(err));
    }
  },

  async handleInbound(
    ctx: AdapterContext<GitHubConfig, GitHubSecrets>,
    input: InboundDispatchInput,
  ): Promise<InboundDispatchResult> {
    const eventType = input.headers['x-github-event'];
    const payload = input.payload as GitHubEventPayload & {
      repository?: { full_name?: string };
    };
    const guid = input.headers['x-github-delivery'];
    // A verified delivery that cannot be applied is a recorded refusal, never a throw the door
    // answers 500 with and no row remembers.
    const refuseRecorded = async (
      code: InboundRefusalCode,
      detail: string,
      path: string,
    ): Promise<never> => {
      const deliveryId = await recordRefusedInbound({
        bindingId: ctx.bindingId,
        eventName: `${eventType ?? 'unknown'}.${payload?.action ?? 'unknown'}`,
        payload,
        requestId: guid,
        code,
        detail,
      });
      throw refusedInbound(code, detail, deliveryId, path);
    };
    if (!eventType) {
      return refuseRecorded(
        'WEBHOOK_EVENT_MISSING',
        'github webhook: the x-github-event header is missing, so there is no event to apply',
        '',
      );
    }

    const arrived = payload?.repository?.full_name;
    const expected =
      ctx.config?.owner && ctx.config?.repo ? `${ctx.config.owner}/${ctx.config.repo}` : null;
    if (arrived && expected && arrived.toLowerCase() !== expected.toLowerCase()) {
      return refuseRecorded(
        'WEBHOOK_FOREIGN_REPOSITORY',
        `github webhook: delivery is for ${arrived}, this binding is ${expected}`,
        '/repository/full_name',
      );
    }
    const facts: InboundFact[] = [];
    const { deliveryId, result } = await applyClaimedInbound(
      {
        bindingId: ctx.bindingId,
        eventName: `${eventType}.${payload?.action ?? 'unknown'}`,
        payload,
        ...(guid ? { requestId: guid } : {}),
      },
      async () => ({
        actions: await handleGitHubEvent(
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
      }),
      (tx) => input.emitFacts(tx, facts),
    );
    return { deliveryId, actions: (result?.actions ?? 0) + facts.length };
  },
};

/**
 * GitHub's declaration.
 *
 * `core-mediated` since ISS-1074: Forge holds the App credential and makes the call, and an agent
 * asks for it at `/api/projects/:id/integrations/source/…`. It said `none` before
 * ISS-1074, and the sentence beside it — "the agent works the repository with the runner box's
 * own git credentials" — was true of the TREE and wrong about the repository: reading a diff,
 * reading a failing job's log and writing a review are not git, and every one of them was being
 * done by shelling out to `gh` under a person's account. Tree work is still git's and is out of
 * scope here.
 */
export const githubIntegration = declareIntegration<GitHubConfig, GitHubSecrets>({
  provider: 'github',
  capabilities: {
    // Merging is `POST /api/issues/:id/merge-pull-request` (`source-host/merge.ts`), never an
    // outbound verb, so nothing dispatches through this adapter.
    canDispatch: false,
    canReceiveWebhook: true,
    // GitHub calls on every push and pull request against a repository this App is installed on.
    // A live binding that has recorded nothing is a pipe that is not carrying, not a quiet repo.
    inboundUnprompted: true,
    canDeploy: false,
    liveConfirmGate: false,
    hasDeliveryLog: true,
    multiBinding: false,
    webhookHeader: 'x-github-event',
    webhookSignatureHeader: 'x-hub-signature-256',
    structuredRollback: false,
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
    connectionConfig: githubConnectionConfig,
    connectionPatchConfig: githubConnectionConfig.partial(),
    bindingConfig: githubConfigBase,
    patchConfig: githubConfigBase.partial(),
    secrets: githubSecretsSchema,
    patchSecrets: githubSecretsSchema.partial(),
    primaryCredentialField: 'privateKey',
    previousCredentialField: 'previousPrivateKey',
    independentSecretFields: [],
    bindingConfigKeys: GITHUB_BINDING_CONFIG_KEYS,
  },
  usage: {
    hint: "Read and write pull requests at `/api/projects/:id/integrations/source/…` — a commit's or a branch's checks (`commits/:sha/checks`, `branches/:ref/checks`), a diff, a failing check run's log, a comment, a new pull request, an edit or a close (`PATCH change-requests/:number`, `…/close`), Forge's record of one re-read (`…/refresh`), reviewers, a verdict. Never `gh`: the App is the identity, and no credential reaches this box. Nothing there merges: the merge is `POST /api/issues/:id/merge-pull-request { pullRequest }`, a step of a release cut naming its issues and approved.",
  },
  presentation: {
    label: 'GitHub',
    alwaysEnvironmentKeyed: false,
    neverCheckedDetail: say('integrations.detail.neverGithub'),
    cardMeta: (config) => ({
      host: githubHostOf(config),
      ...(typeof config.owner === 'string' && typeof config.repo === 'string'
        ? { repositoryPath: `${config.owner}/${config.repo}` }
        : {}),
    }),
  },
  adapter: githubAdapterMethods,
  sourceHost: githubSourceHost,
  gitCredential: githubGitCredential,
});
