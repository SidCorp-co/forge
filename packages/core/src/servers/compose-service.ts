// REQ-152 BC-8: a file's secrets are named secret://<scope>/<name>, handed at claim (`order-secrets.ts`), a file
// carrying a value is refused; a succeeded add records the service as its project's, and only such a one is removed.

import type { ServerCommandRequest } from '@forge/contracts/servers';
import { type TierFacts, tierOfResource } from '@forge/contracts/tiers';
import { and, eq, isNotNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { type serverCommands, serverServices } from '../db/schema-servers.js';
import type { Refusal } from '../lib/refusal.js';
import { listProjectHeads } from '../projects/index.js';
import { isImageRef, refuse } from './order-values.js';
import { serversOfProject } from './read.js';
import { logValueHoldsSecret } from './report-shapes.js';
import { serviceNameTakenRefusal, serviceOtherProjectRefusal } from './rules.js';

export const COMPOSE_SERVICE_LIMITS = {
  ports: 10,
  volumes: 10,
  files: 10,
  fileChars: 6000,
  env: 30,
  envChars: 500,
  networks: 5,
} as const;

export const PROJECT_SECRET_IN_TEXT = /secret:\/\/[a-z][a-z0-9-]{0,62}\/[a-z][a-z0-9-]{0,62}/g;

const SERVICE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const PORT = /^(?:(?:\d{1,3}\.){3}\d{1,3}:)?\d{1,5}:\d{1,5}(?:\/(?:tcp|udp))?$/;
const ABS = /^\/(?:[A-Za-z0-9_.@-]+\/?)*$/;
const VOLUME_NAME = /^[a-z0-9][a-z0-9_.-]{0,62}$/;
const REL = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*)*$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const NETWORK = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+$/;
const USERNAME = /^[A-Za-z0-9_.@-]{1,64}$/;
const WHOLE_SECRET = /^secret:\/\/[a-z][a-z0-9-]{0,62}\/[a-z][a-z0-9-]{0,62}$/;
const noDots = (p: string) => !p.split('/').some((s) => s === '..' || s === '.');

export const COMPOSE_SERVICE_LEGAL = `docker add_service takes { name: the new compose service (lower-case letters, digits, - and _), image: an image reference with a version tag or a sha256 digest, ports?: up to ${COMPOSE_SERVICE_LIMITS.ports} of "[ip:]host:container[/tcp|udp]", volumes?: up to ${COMPOSE_SERVICE_LIMITS.volumes} of "<absolute host path or volume name>:<absolute container path>[:ro|:rw]", files?: up to ${COMPOSE_SERVICE_LIMITS.files} of { path: a relative path, mount: the absolute path in the container, content: up to ${COMPOSE_SERVICE_LIMITS.fileChars} characters, each secret named secret://<scope>/<name> }, env?: up to ${COMPOSE_SERVICE_LIMITS.env} of NAME: a plain value or secret://<scope>/<name>, networks?: up to ${COMPOSE_SERVICE_LIMITS.networks} names of networks the machine's compose project holds, basicAuth?: { host: the public host name it is served at behind a password, user, password: secret://<scope>/<name> }; it takes no other field`;

const isVolume = (v: unknown) => {
  if (typeof v !== 'string') return false;
  const [host = '', container = '', mode, ...more] = v.split(':');
  if (more.length > 0 || (mode !== undefined && mode !== 'ro' && mode !== 'rw')) return false;
  const hostOk = (ABS.test(host) && noDots(host)) || VOLUME_NAME.test(host);
  return hostOk && ABS.test(container) && noDots(container);
};

const list = (v: unknown, max: number, test: (x: unknown) => boolean) =>
  Array.isArray(v) && v.length <= max && v.every(test);

function fileFault(file: unknown, where: string): Refusal | null {
  const at = 'docker add_service';
  if (file === null || typeof file !== 'object' || Array.isArray(file)) {
    return refuse(where, `${at}: a file is { path, mount, content }. ${COMPOSE_SERVICE_LEGAL}`);
  }
  const f = file as Record<string, unknown>;
  const extra = Object.keys(f).find((k) => !['path', 'mount', 'content'].includes(k));
  if (extra !== undefined) {
    return refuse(`${where}/${extra}`, `${at}: a file takes path, mount and content only`);
  }
  if (typeof f.path !== 'string' || !REL.test(f.path) || f.path.length > 200) {
    return refuse(
      `${where}/path`,
      `${at}: path is a relative path of letters, digits, _ . - and /`,
    );
  }
  if (typeof f.mount !== 'string' || !ABS.test(f.mount) || !noDots(f.mount)) {
    return refuse(`${where}/mount`, `${at}: mount is an absolute path in the container`);
  }
  if (typeof f.content !== 'string' || f.content.length > COMPOSE_SERVICE_LIMITS.fileChars) {
    return refuse(
      `${where}/content`,
      `${at}: content is text of up to ${COMPOSE_SERVICE_LIMITS.fileChars} characters`,
    );
  }
  const line = f.content
    .replace(PROJECT_SECRET_IN_TEXT, 'secretref')
    .split('\n')
    .findIndex((l) => logValueHoldsSecret(l));
  if (line >= 0) {
    return {
      code: 'SERVER_COMMAND_PARAM_SECRET',
      path: `${where}/content`,
      detail: `${at}: line ${line + 1} of ${f.path} holds a credential, so the order is refused before it is saved. Name it secret://<scope>/<name>, a secret this project holds, and the machine's agent writes its value into the file; nothing of the file is repeated here`,
    };
  }
  return null;
}

function envFault(env: unknown, where: string): Refusal | null {
  const at = 'docker add_service';
  const entries =
    env !== null && typeof env === 'object' && !Array.isArray(env) ? Object.entries(env) : null;
  if (!entries || entries.length > COMPOSE_SERVICE_LIMITS.env) {
    return refuse(where, `${at}: env is not a legal value. ${COMPOSE_SERVICE_LEGAL}`);
  }
  for (const [name, value] of entries) {
    const legal =
      ENV_NAME.test(name) &&
      typeof value === 'string' &&
      value.length <= COMPOSE_SERVICE_LIMITS.envChars &&
      !value.includes('\n');
    if (!legal) {
      return refuse(
        `${where}/${name}`,
        `${at}: env is not a legal value. ${COMPOSE_SERVICE_LEGAL}`,
      );
    }
    if (!WHOLE_SECRET.test(value) && logValueHoldsSecret(`${name}=${value}`)) {
      return {
        code: 'SERVER_COMMAND_PARAM_SECRET',
        path: `${where}/${name}`,
        detail: `${at}: env ${name} holds a credential, so the order is refused before it is saved. Name it secret://<scope>/<name>, a secret this project holds; the value is not repeated here`,
      };
    }
  }
  return null;
}

function basicAuthFault(auth: unknown, where: string): Refusal | null {
  const a = (auth ?? {}) as Record<string, unknown>;
  const legal =
    typeof auth === 'object' &&
    !Array.isArray(auth) &&
    Object.keys(a).every((k) => ['host', 'user', 'password'].includes(k)) &&
    typeof a.host === 'string' &&
    HOSTNAME.test(a.host) &&
    typeof a.user === 'string' &&
    USERNAME.test(a.user) &&
    typeof a.password === 'string' &&
    WHOLE_SECRET.test(a.password);
  if (legal) return null;
  return refuse(
    where,
    `docker add_service: basicAuth is { host, user, password: secret://<scope>/<name> }, the password never typed in the order. ${COMPOSE_SERVICE_LEGAL}`,
  );
}

function attachFault(params: Record<string, unknown>, label: string): Refusal | null {
  const env = params.env === undefined ? null : envFault(params.env, `/${label}/env`);
  if (env) return env;
  if (
    params.networks !== undefined &&
    !list(
      params.networks,
      COMPOSE_SERVICE_LIMITS.networks,
      (n) => typeof n === 'string' && NETWORK.test(n),
    )
  ) {
    return refuse(
      `/${label}/networks`,
      `docker add_service: networks is not a legal value. ${COMPOSE_SERVICE_LEGAL}`,
    );
  }
  return params.basicAuth === undefined
    ? null
    : basicAuthFault(params.basicAuth, `/${label}/basicAuth`);
}

export function composeServiceFault(
  params: Record<string, unknown>,
  label = 'params',
): Refusal | null {
  const at = 'docker add_service';
  const extra = Object.keys(params).find(
    (k) =>
      !['name', 'image', 'ports', 'volumes', 'files', 'env', 'networks', 'basicAuth'].includes(k),
  );
  if (extra !== undefined) {
    return refuse(
      `/${label}/${extra}`,
      `${at}: field ${extra} is not one it takes. ${COMPOSE_SERVICE_LEGAL}`,
    );
  }
  if (typeof params.name !== 'string' || !SERVICE.test(params.name)) {
    return refuse(`/${label}/name`, `${at}: name is required. ${COMPOSE_SERVICE_LEGAL}`);
  }
  if (typeof params.image !== 'string' || !isImageRef(params.image)) {
    return refuse(`/${label}/image`, `${at}: image is required. ${COMPOSE_SERVICE_LEGAL}`);
  }
  if (
    params.ports !== undefined &&
    !list(params.ports, COMPOSE_SERVICE_LIMITS.ports, (p) => typeof p === 'string' && PORT.test(p))
  ) {
    return refuse(`/${label}/ports`, `${at}: ports is not a legal value. ${COMPOSE_SERVICE_LEGAL}`);
  }
  if (
    params.volumes !== undefined &&
    !list(params.volumes, COMPOSE_SERVICE_LIMITS.volumes, isVolume)
  ) {
    return refuse(
      `/${label}/volumes`,
      `${at}: volumes is not a legal value. ${COMPOSE_SERVICE_LEGAL}`,
    );
  }
  const attached = attachFault(params, label);
  if (attached) return attached;
  if (params.files === undefined) return null;
  if (!Array.isArray(params.files) || params.files.length > COMPOSE_SERVICE_LIMITS.files) {
    return refuse(`/${label}/files`, `${at}: files is not a legal value. ${COMPOSE_SERVICE_LEGAL}`);
  }
  for (const [i, file] of params.files.entries()) {
    const fault = fileFault(file, `/${label}/files/${i}`);
    if (fault) return fault;
  }
  const paths = params.files.map((f) => (f as { path: string }).path);
  if (new Set(paths).size !== paths.length) {
    return refuse(`/${label}/files`, `${at}: two files share a path; a path is named once`);
  }
  return null;
}

export function composeServiceRefs(params: Record<string, unknown>): string[] {
  const files = Array.isArray(params.files) ? params.files : [];
  const inFiles = files.flatMap((f) =>
    f && typeof (f as { content?: unknown }).content === 'string'
      ? ((f as { content: string }).content.match(PROJECT_SECRET_IN_TEXT) ?? [])
      : [],
  );
  const given = [
    ...Object.values((params.env ?? {}) as Record<string, unknown>),
    (params.basicAuth as { password?: unknown } | undefined)?.password,
  ];
  return [
    ...inFiles,
    ...given.filter((v): v is string => typeof v === 'string' && WHOLE_SECRET.test(v)),
  ];
}

/** A service is added to or removed from a production machine by nobody's order (ISS-2402 c8). */
export function prodServiceActRefusal(
  action: string,
  server: { name: string; environment: string },
): Refusal {
  return {
    code: 'SERVER_SERVICE_PROD_ACT_REFUSED',
    path: '/action',
    detail: `${action} is refused on server ${server.name} (${server.environment === 'prod' ? 'production' : 'declared production'}): an auxiliary service is added or removed only off production; a person changes production on the machine itself`,
  };
}

export function removeServiceFault(
  params: Record<string, unknown>,
  label = 'params',
): Refusal | null {
  const extra = Object.keys(params).find((k) => k !== 'name');
  const bad =
    extra ?? (typeof params.name === 'string' && SERVICE.test(params.name) ? null : 'name');
  if (bad === null) return null;
  return refuse(
    `/${label}/${bad}`,
    'docker remove_service takes { name: the service an add_service order created }; it takes no other field',
  );
}

export const serviceOrderedFor = (request: {
  action: string;
  params?: Record<string, unknown> | undefined;
  service?: string | undefined;
}): string | undefined =>
  request.service ??
  (request.action === 'remove_service' && typeof request.params?.name === 'string'
    ? request.params.name
    : undefined);

async function heldOn(serverId: string, name: string) {
  const [held] = await db
    .select({
      projectId: serverServices.projectId,
      addedByCommandId: serverServices.addedByCommandId,
    })
    .from(serverServices)
    .where(and(eq(serverServices.serverId, serverId), eq(serverServices.name, name)));
  return held;
}

function notAddedRefusal(name: string, machine: string): Refusal {
  return {
    code: 'SERVER_SERVICE_NOT_ADDED',
    path: '/params/name',
    detail: `${name} on ${machine} was not created by an add_service order, so no order removes it; a person removes it on the machine, and DELETE /api/projects/<id>/servers/${machine}/services/${name} unregisters it`,
  };
}

export async function composeServiceOwnerFault(
  projectId: string,
  server: { id: string; name: string },
  service: string,
  action: string,
  params: Record<string, unknown>,
): Promise<Refusal | null> {
  if (action !== 'add_service' && action !== 'remove_service') return null;
  if (typeof params.name !== 'string') return null;
  const held = await heldOn(server.id, params.name);
  if (action === 'remove_service') {
    if (service !== params.name) {
      return refuse(
        '/service',
        `docker remove_service is ordered for the service it removes: service ${service} and params.name ${params.name} differ`,
      );
    }
    return held?.addedByCommandId ? null : notAddedRefusal(params.name, server.name);
  }
  if (!held) return null;
  const heads = await listProjectHeads([held.projectId, projectId]);
  const slug = (id: string) => heads.find((h) => h.id === id)?.slug ?? id;
  if (held.projectId !== projectId) {
    return {
      ...serviceOtherProjectRefusal(
        params.name,
        server.name,
        slug(held.projectId),
        slug(projectId),
      ),
      path: '/params/name',
    };
  }
  return {
    ...serviceNameTakenRefusal(params.name, server.name, slug(projectId)),
    path: '/params/name',
    detail: `machine ${server.name} already has a service named ${params.name} of this project; an add never replaces a service, a deploy or set_env changes one`,
  };
}

export async function settleServiceRecord(
  tx: Pick<typeof db, 'insert' | 'delete'>,
  row: typeof serverCommands.$inferSelect,
): Promise<void> {
  const name = (row.params as { name?: unknown }).name;
  if (row.state !== 'succeeded' || !row.serverId || typeof name !== 'string') return;
  if (row.action === 'add_service') {
    await tx
      .insert(serverServices)
      .values({
        serverId: row.serverId,
        projectId: row.projectId,
        name,
        environment: row.serviceEnvironment,
        addedByCommandId: row.id,
      })
      .onConflictDoNothing();
  } else if (row.action === 'remove_service') {
    await tx
      .delete(serverServices)
      .where(
        and(
          eq(serverServices.serverId, row.serverId),
          eq(serverServices.name, name),
          eq(serverServices.projectId, row.projectId),
          isNotNull(serverServices.addedByCommandId),
        ),
      );
  }
}

export async function prodServiceActFault(
  projectId: string,
  request: ServerCommandRequest,
  facts: TierFacts,
): Promise<Refusal | null> {
  if (request.action !== 'add_service' && request.action !== 'remove_service') return null;
  const machine = (await serversOfProject(projectId)).find((s) => s.name === request.server);
  if (machine?.kind !== 'docker') return null;
  const { tier } = tierOfResource(
    { kind: 'server', name: machine.name, serverEnvironment: machine.environment },
    facts,
  );
  return machine.environment === 'prod' || tier === 'production'
    ? prodServiceActRefusal(request.action, machine)
    : null;
}
