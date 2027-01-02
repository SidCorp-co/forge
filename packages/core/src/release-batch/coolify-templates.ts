// ISS-2427 (REQ-168 BC-1, BC-2): an application created from one the project's Coolify binding
// deploys (its build pack, variables, health check and server copied by Coolify's clone, the domains
// the caller gives), which becomes a target of that binding; and the health check and rolling
// replace settings of a bound application. The binding is the scope: the template is one of its
// targets, the new application lands on the template's own server, and each act passes the project's
// tier policy and is recorded as a production act naming the application. Authorisation is the
// route's (`deploys.run`).

import {
  type ApplicationPatch,
  type ApplicationSettings,
  buildResourceClient,
  type CoolifyConfig,
  type CoolifySecrets,
  type CoolifyTarget,
} from '../integrations/deploy/index.js';
import { buildContextFromBinding } from '../integrations/index.js';
import { readBinding, requireAgentTier, writeBinding } from '../project-config/index.js';
import { type CoolifyIntegrationRow, refuseCoolify } from './coolify-commands.js';
import { requireIntegration, requireTarget } from './coolify-controls.js';
import { COOLIFY_TIER_GRANTORS, COOLIFY_UNNAMED } from './coolify-env.js';

export interface HealthCheckInput {
  enabled?: boolean | undefined;
  path?: string | undefined;
  port?: number | undefined;
  host?: string | undefined;
  method?: string | undefined;
  returnCode?: number | undefined;
  scheme?: 'http' | 'https' | undefined;
  responseText?: string | undefined;
  intervalSeconds?: number | undefined;
  timeoutSeconds?: number | undefined;
  retries?: number | undefined;
  startPeriodSeconds?: number | undefined;
}

export interface RollingInput {
  drainSeconds?: number | undefined;
  stopGraceSeconds?: number | undefined;
}

interface Actor {
  projectId: string;
  integrationId?: string | undefined;
  userId: string;
  agency?: string | undefined;
}

const SETTINGS_DOOR = 'PATCH /api/projects/:projectId/integrations/coolify/settings';

function clientOf(row: CoolifyIntegrationRow) {
  return buildResourceClient(buildContextFromBinding<CoolifyConfig, CoolifySecrets>(row.pair));
}

/** The bound application a call names; one the binding does not deploy is refused by name. */
export function boundApplication(row: CoolifyIntegrationRow, uuid?: string): CoolifyTarget {
  const targets = (row.config as CoolifyConfig | null)?.targets ?? [];
  if (uuid !== undefined && !targets.some((t) => t.resourceUuid === uuid)) {
    throw refuseCoolify(
      'COOLIFY_APPLICATION_NOT_BOUND',
      `application ${uuid} is none this project's Coolify binding ${row.id} deploys; it deploys ${targets.map((t) => `${t.label}=${t.resourceUuid}`).join(', ') || 'none'}. Nothing was changed`,
      '/resourceUuid',
    );
  }
  return requireTarget(row, uuid);
}

async function gate(
  actor: Actor,
  row: CoolifyIntegrationRow,
  act: 'configure' | 'write',
  door: string,
  target: CoolifyTarget,
): Promise<void> {
  await requireAgentTier(
    actor.projectId,
    actor.agency ?? 'unknown',
    { kind: 'environment', name: row.environment, unnamed: COOLIFY_UNNAMED },
    act,
    COOLIFY_TIER_GRANTORS,
    undefined,
    door,
    {
      resource: { kind: 'application', name: target.label },
      detail: { ref: `${door}:${target.resourceUuid}`, resourceUuid: target.resourceUuid },
    },
  );
}

const given = <T extends object>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as ApplicationPatch;

/** The Coolify fields a health check and a rolling replace set; only what the caller named. */
export function settingsPatch(health?: HealthCheckInput, rolling?: RollingInput): ApplicationPatch {
  const h = health ?? {};
  return given({
    health_check_enabled: h.enabled,
    health_check_path: h.path,
    health_check_port: h.port === undefined ? undefined : String(h.port),
    health_check_host: h.host,
    health_check_method: h.method,
    health_check_return_code: h.returnCode,
    health_check_scheme: h.scheme,
    health_check_response_text: h.responseText,
    health_check_interval: h.intervalSeconds,
    health_check_timeout: h.timeoutSeconds,
    health_check_retries: h.retries,
    health_check_start_period: h.startPeriodSeconds,
    rolling_update_drain_seconds: rolling?.drainSeconds,
    stop_grace_period: rolling?.stopGraceSeconds,
    // a consistent container name keeps one container per app, so Coolify cannot start the new one
    // beside the old: a rolling replace asked for turns it off
    is_consistent_container_name_enabled: rolling ? false : undefined,
  });
}

/**
 * What stops Coolify replacing the container without downtime, read off the application: Coolify
 * stops the old container first where its name is fixed or a host port is mapped, and without a
 * health check it cannot tell when the new one is ready.
 */
export function rollingBlockers(s: ApplicationSettings): string[] {
  return [
    ...(s.health_check_enabled === true ? [] : ['the health check is off']),
    ...(s.is_consistent_container_name_enabled === true
      ? ['a consistent container name is on']
      : []),
    ...(typeof s.ports_mappings === 'string' && s.ports_mappings.trim() !== ''
      ? [`host ports are mapped (${s.ports_mappings})`]
      : []),
  ];
}

function readingOf(s: ApplicationSettings) {
  const blockers = rollingBlockers(s);
  return {
    healthCheck: {
      enabled: s.health_check_enabled ?? null,
      path: s.health_check_path ?? null,
      port: s.health_check_port ?? null,
      host: s.health_check_host ?? null,
      method: s.health_check_method ?? null,
      returnCode: s.health_check_return_code ?? null,
      scheme: s.health_check_scheme ?? null,
      intervalSeconds: s.health_check_interval ?? null,
      timeoutSeconds: s.health_check_timeout ?? null,
      retries: s.health_check_retries ?? null,
      startPeriodSeconds: s.health_check_start_period ?? null,
    },
    rolling: {
      drainSeconds: s.rolling_update_drain_seconds ?? null,
      ready: blockers.length === 0,
      blockers,
    },
    domains: s.fqdn ?? null,
  };
}

/** The health check and rolling replace a bound application reads at. */
export async function readCoolifySettings(input: Actor & { resourceUuid?: string | undefined }) {
  const row = await requireIntegration(input);
  const target = boundApplication(row, input.resourceUuid);
  const settings = await clientOf(row).applicationSettings(target.resourceUuid);
  return {
    integrationId: row.id,
    resourceUuid: target.resourceUuid,
    targetLabel: target.label,
    ...readingOf(settings),
  };
}

/** Set a bound application's health check and rolling replace, then read them back. */
export async function setCoolifySettings(
  input: Actor & {
    resourceUuid?: string | undefined;
    healthCheck?: HealthCheckInput | undefined;
    rolling?: RollingInput | undefined;
  },
) {
  const row = await requireIntegration(input);
  const target = boundApplication(row, input.resourceUuid);
  const patch = settingsPatch(input.healthCheck, input.rolling);
  if (Object.keys(patch).length === 0) {
    throw refuseCoolify(
      'COOLIFY_REFUSED',
      'the body sets nothing: name at least one field of healthCheck or rolling',
      '/healthCheck',
    );
  }
  await gate(input, row, 'configure', 'coolify.application.settings', target);
  const client = clientOf(row);
  await client.updateApplication(target.resourceUuid, patch);
  return {
    integrationId: row.id,
    resourceUuid: target.resourceUuid,
    targetLabel: target.label,
    set: Object.keys(patch).sort(),
    ...readingOf(await client.applicationSettings(target.resourceUuid)),
  };
}

async function bindingWithApp(input: Actor, row: CoolifyIntegrationRow, label: string) {
  const read = await readBinding(input.projectId, row.id);
  if (!read?.ok) {
    throw refuseCoolify(
      'COOLIFY_INTEGRATION_UNRESOLVED',
      `binding ${row.id} has no binding document to add an application to${read && !read.ok ? `: ${read.unrepresentable}` : ''}; nothing was created`,
    );
  }
  const target = read.held.document.target;
  if (target.provider !== 'coolify') throw new Error(`binding ${row.id} is not a Coolify binding`);
  if (target.applications.some((a) => a.label === label)) {
    throw refuseCoolify(
      'COOLIFY_TARGET_UNRESOLVED',
      `label "${label}" already names an application of binding ${row.id}; give the new one another \`label\`. Nothing was created`,
      '/label',
    );
  }
  return { held: read.held, target };
}

async function serverCheck(
  client: ReturnType<typeof clientOf>,
  asked: string | undefined,
  serverUuid: string,
) {
  if (asked === undefined || asked === serverUuid) return;
  const held = (await client.listServers()).find((s) => s.uuid === serverUuid);
  if (held && held.name.toLowerCase() === asked.toLowerCase()) return;
  throw refuseCoolify(
    'COOLIFY_SERVER_NOT_BOUND',
    `server "${asked}" is not the one this binding's application runs on (${held ? `${held.name}, ` : ''}${serverUuid}); an application made from a bound one lands on that server. Nothing was created`,
    '/server',
  );
}

/**
 * Create an application from one the binding deploys, under the caller's name and domains, bind it
 * as a target of the same binding, then apply the health check and rolling replace asked.
 */
export async function createCoolifyFromTemplate(
  input: Actor & {
    from?: string | undefined;
    name: string;
    label?: string | undefined;
    domains: string[];
    server?: string | undefined;
    healthCheck?: HealthCheckInput | undefined;
    rolling?: RollingInput | undefined;
  },
) {
  const row = await requireIntegration(input);
  const template = boundApplication(row, input.from);
  const label = input.label ?? input.name;
  const { held, target } = await bindingWithApp(input, row, label);
  const client = clientOf(row);
  const destination = (await client.applicationDestinations(template.resourceUuid)).find(
    (d) => d.primary,
  );
  if (!destination?.serverUuid) {
    throw refuseCoolify(
      'COOLIFY_ANSWER_INCOMPLETE',
      `Coolify named no destination and server for application ${template.label} (${template.resourceUuid}), which the new one is created on; nothing was created`,
    );
  }
  await serverCheck(client, input.server, destination.serverUuid);
  await gate(input, row, 'configure', 'coolify.application.template', {
    ...template,
    label,
  });
  const { uuid } = await client.cloneApplication(template.resourceUuid, {
    destination_uuid: destination.uuid,
    name: input.name,
  });
  const written = await writeBinding({
    projectId: input.projectId,
    bindingId: row.id,
    userId: input.userId,
    baseRevision: held.revision,
    raw: {
      ...held.document,
      target: { ...target, applications: [...target.applications, { label, resourceUuid: uuid }] },
    },
  });
  if (!written.ok) {
    throw refuseCoolify(
      'COOLIFY_APPLICATION_NOT_BOUND',
      `Coolify created application ${uuid} from ${template.label}, and Forge could not add it to binding ${row.id}: ${written.refusals.map((r) => `${r.code} ${r.detail.replace(/\.+$/, '')}`).join('; ')}. Its domains are still the template's: add it to the binding once that is fixed, or remove it in Coolify`,
    );
  }
  // the clone carries the template's domains: they are replaced before anything else is set
  await client.updateApplication(uuid, {
    domains: input.domains.join(','),
    ...settingsPatch(input.healthCheck, input.rolling),
  });
  return {
    integrationId: row.id,
    application: {
      uuid,
      name: input.name,
      label,
      server: destination.serverUuid,
      templatedFrom: { label: template.label, resourceUuid: template.resourceUuid },
    },
    binding: { id: row.id, revision: written.held.revision },
    ...readingOf(await client.applicationSettings(uuid)),
    next: `it is a target of binding ${row.id} now and is not deployed: check its variables (GET …/integrations/coolify/env?resourceUuid=${uuid}), adjust its health check with ${SETTINGS_DOOR}, then deploy it`,
  };
}
