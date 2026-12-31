/**
 * Coolify log READS — the build log of a deployment and the runtime log of a
 * live container. Split out of `adapter.ts` because neither is part of the
 * fixed `IntegrationAdapter` interface: the logs routes
 * (`integration-door/coolify-logs.ts`) call them directly, and adapter.ts was over its 500-line budget.
 */

import { scrubLogText } from '@forge/observability';
import { parse } from 'yaml';
import {
  type BindingWithConnection,
  buildContextFromBinding,
  isPreviousCredentialValid,
} from '../../index.js';
import { CoolifyApiError, CoolifyClient } from './client.js';
import { flattenLogs, logDigest, redactCoolifyEnvDump, tailLog } from './logs.js';
import type { CoolifyConfig, CoolifySecrets } from './types.js';

/** Shared by the adapter's own dispatch and health paths, both reads here, and the release gate's
 *  reading of what Forge deployed, which passes a shorter `timeoutMs` because it runs every tick. */
export function buildClient(
  ctx: { config: CoolifyConfig; secrets: CoolifySecrets },
  timeoutMs?: number,
): CoolifyClient {
  const opts: ConstructorParameters<typeof CoolifyClient>[0] = {
    baseUrl: ctx.config.baseUrl,
    apiToken: ctx.secrets.apiToken,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
  if (ctx.secrets.previousApiToken && isPreviousCredentialValid(ctx.secrets)) {
    opts.previousApiToken = ctx.secrets.previousApiToken;
  }
  return new CoolifyClient(opts);
}

interface CoolifyDeploymentLogsResult {
  deploymentUuid: string;
  status: string | null;
  /** Git SHA this deployment built, or null when Coolify did not report one. */
  commit: string | null;
  logs: string;
  /** True when the log was tailed (older lines or leading bytes dropped). */
  truncated: boolean;
  /** When these bytes were read from Coolify, ISO-8601. */
  fetchedAt: string;
  /** Short sha256 of the returned text — see {@link logDigest}. */
  logsDigest: string;
}

export async function fetchCoolifyDeploymentLogs(
  pair: BindingWithConnection,
  deploymentUuid: string,
  lines?: number,
): Promise<CoolifyDeploymentLogsResult> {
  const ctx = buildContextFromBinding<CoolifyConfig, CoolifySecrets>(pair);
  const client = buildClient(ctx);
  const dep = await client.getDeployment(deploymentUuid);
  const raw = flattenLogs(dep.logs);
  const extraSecrets = [ctx.secrets.apiToken, ctx.secrets.previousApiToken].filter(
    (s): s is string => typeof s === 'string' && s.length > 0,
  );
  const preRedacted = redactCoolifyEnvDump(raw);
  const scrubbed = scrubLogText(preRedacted, extraSecrets);
  const { text, truncated } = tailLog(scrubbed, lines);
  return {
    deploymentUuid,
    status: dep.status ?? null,
    commit: dep.commit ?? null,
    logs: text,
    truncated,
    fetchedAt: new Date().toISOString(),
    logsDigest: logDigest(text),
  };
}

const SECRET_NAME = /SECRET|TOKEN|PASS|KEY|DSN|CREDENTIAL|AUTH/i;
const PLAIN_VALUE = /^(?:[a-z]+|[A-Z]+|\d+)$/;

function envSecrets(envs: readonly { key: string; value: string }[]): string[] {
  return envs
    .filter((e) => SECRET_NAME.test(e.key) || !PLAIN_VALUE.test(e.value))
    .flatMap((e) => e.value.split('\n'))
    .map((v) => v.replace(/^'(.*)'$/, '$1').trim());
}

/** The compose services an application runs; none where it is one container. */
function composeServices(app: { build_pack?: string; docker_compose_raw?: string | null }) {
  if (app.build_pack !== 'dockercompose') return [];
  let doc: unknown;
  try {
    doc = parse(app.docker_compose_raw ?? '');
  } catch {
    return [];
  }
  const services = (doc as { services?: unknown } | null)?.services;
  return services && typeof services === 'object' ? Object.keys(services) : [];
}

/** A name no compose file can hold: a Coolify that reads `service_name` answers it 404. */
const NO_SUCH_SERVICE = 'forge-probe--no-such-service';

async function picksByService(client: CoolifyClient, resourceUuid: string): Promise<boolean> {
  try {
    await client.getApplicationLogs(resourceUuid, { lines: 1, serviceName: NO_SUCH_SERVICE });
    return false;
  } catch (err) {
    if (err instanceof CoolifyApiError && err.status === 404) return true;
    throw err;
  }
}

/** Why a service's log was not read: each is a refusal the door words. */
export type RuntimeLogServiceFault =
  | { fault: 'unknown'; asked: string; services: string[] }
  | { fault: 'required'; services: string[] }
  | { fault: 'unselectable'; asked: string; services: string[] }
  | { fault: 'not-running'; asked: string; services: string[] };

interface CoolifyRuntimeLogsResult {
  service?: string;
  services?: string[];
  note?: string;
  resourceUuid: string;
  logs: string;
  truncated: boolean;
  fetchedAt: string;
  logsDigest: string;
}

export async function fetchCoolifyRuntimeLogs(
  pair: BindingWithConnection,
  resourceUuid: string,
  lines?: number,
  service?: string,
): Promise<CoolifyRuntimeLogsResult | RuntimeLogServiceFault> {
  const ctx = buildContextFromBinding<CoolifyConfig, CoolifySecrets>(pair);
  const client = buildClient(ctx);
  const services = composeServices(await client.getApplication(resourceUuid));
  if (service !== undefined && !services.includes(service)) {
    return { fault: 'unknown', asked: service, services };
  }
  const several = services.length > 1;
  const picks = several && (await picksByService(client, resourceUuid));
  if (several && service !== undefined && !picks) {
    return { fault: 'unselectable', asked: service, services };
  }
  if (service === undefined && picks) return { fault: 'required', services };
  let res: { logs?: string };
  try {
    res = await client.getApplicationLogs(resourceUuid, {
      ...(lines !== undefined ? { lines } : {}),
      ...(several && service !== undefined ? { serviceName: service } : {}),
    });
  } catch (err) {
    if (service !== undefined && err instanceof CoolifyApiError && err.status === 404) {
      return { fault: 'not-running', asked: service, services };
    }
    throw err;
  }
  const raw = typeof res.logs === 'string' ? res.logs : '';
  const extraSecrets = [
    ctx.secrets.apiToken,
    ctx.secrets.previousApiToken,
    ...envSecrets(await client.listApplicationEnvSecrets(resourceUuid)),
  ].filter((s): s is string => typeof s === 'string' && s.length > 0);
  const scrubbed = scrubLogText(redactCoolifyEnvDump(raw), extraSecrets);
  const { text, truncated } = tailLog(scrubbed, lines);
  return {
    resourceUuid,
    ...(service !== undefined ? { service } : {}),
    ...(several && service === undefined
      ? {
          services,
          note: `this application runs ${services.length} services (${services.join(', ')}) and this Coolify cannot pick one: the log is one container's, never the whole application's`,
        }
      : {}),
    logs: text,
    truncated,
    fetchedAt: new Date().toISOString(),
    logsDigest: logDigest(text),
  };
}
