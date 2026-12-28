// The shape an `add_service` order takes on a docker machine (REQ-152 BC-8): a new compose service of
// the ordering project, its image, ports and volumes, and config files whose secret values are named
// `secret://<scope>/<name>`, handed to the agent at claim (`order-secrets.ts`) and written only on the
// machine. A file carrying a value itself is refused, as an argv carrying one is.

import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverServices } from '../db/schema-servers.js';
import type { Refusal } from '../lib/refusal.js';
import { listProjectHeads } from '../projects/index.js';
import { isImageRef, refuse } from './order-values.js';
import { logValueHoldsSecret } from './report-shapes.js';
import { serviceOtherProjectRefusal } from './rules.js';

export const COMPOSE_SERVICE_LIMITS = {
  ports: 10,
  volumes: 10,
  files: 10,
  fileChars: 6000,
} as const;

/** A project secret named inside a config file's text; `g` for every one of them. */
export const PROJECT_SECRET_IN_TEXT = /secret:\/\/[a-z][a-z0-9-]{0,62}\/[a-z][a-z0-9-]{0,62}/g;

const SERVICE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const PORT = /^(?:(?:\d{1,3}\.){3}\d{1,3}:)?\d{1,5}:\d{1,5}(?:\/(?:tcp|udp))?$/;
const ABS = /^\/(?:[A-Za-z0-9_.@-]+\/?)*$/;
const VOLUME_NAME = /^[a-z0-9][a-z0-9_.-]{0,62}$/;
const REL = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*)*$/;
const noDots = (p: string) => !p.split('/').some((s) => s === '..' || s === '.');

export const COMPOSE_SERVICE_LEGAL = `docker add_service takes { name: the new compose service (lower-case letters, digits, - and _), image: an image reference with a version tag or a sha256 digest, ports?: up to ${COMPOSE_SERVICE_LIMITS.ports} of "[ip:]host:container[/tcp|udp]", volumes?: up to ${COMPOSE_SERVICE_LIMITS.volumes} of "<absolute host path or volume name>:<absolute container path>[:ro|:rw]", files?: up to ${COMPOSE_SERVICE_LIMITS.files} of { path: a relative path, mount: the absolute path in the container, content: up to ${COMPOSE_SERVICE_LIMITS.fileChars} characters, each secret named secret://<scope>/<name> } }; it takes no other field`;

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

/** The refusal for `add_service` params that are not exactly its shape; null when they are. */
export function composeServiceFault(
  params: Record<string, unknown>,
  label = 'params',
): Refusal | null {
  const at = 'docker add_service';
  const extra = Object.keys(params).find(
    (k) => !['name', 'image', 'ports', 'volumes', 'files'].includes(k),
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

/** Every project secret the config files of an `add_service` name. */
export function composeServiceRefs(params: Record<string, unknown>): string[] {
  const files = Array.isArray(params.files) ? params.files : [];
  return files.flatMap((f) =>
    f && typeof (f as { content?: unknown }).content === 'string'
      ? ((f as { content: string }).content.match(PROJECT_SECRET_IN_TEXT) ?? [])
      : [],
  );
}

/** An `add_service` naming a service another project owns on this machine is refused; null otherwise. */
export async function composeServiceOwnerFault(
  projectId: string,
  server: { id: string; name: string },
  action: string,
  params: Record<string, unknown>,
): Promise<Refusal | null> {
  if (action !== 'add_service' || typeof params.name !== 'string') return null;
  const [held] = await db
    .select({ projectId: serverServices.projectId })
    .from(serverServices)
    .where(and(eq(serverServices.serverId, server.id), eq(serverServices.name, params.name)));
  if (!held || held.projectId === projectId) return null;
  const heads = await listProjectHeads([held.projectId, projectId]);
  const slug = (id: string) => heads.find((h) => h.id === id)?.slug ?? id;
  return {
    ...serviceOtherProjectRefusal(params.name, server.name, slug(held.projectId), slug(projectId)),
    path: '/params/name',
  };
}
