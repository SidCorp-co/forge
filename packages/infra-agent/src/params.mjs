// What a command may carry, and the refusal that names a command the agent will not run (ISS-1847,
// REQ-126). The agent runs named commands only: every action takes a fixed set of parameters, each
// checked here before any process starts, so an order can never become a free shell line.

import { resolveHeldSecrets } from './held-secrets.mjs';

export class AgentRefusal extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.code = code;
    this.detail = detail;
  }
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const HOST_TARGET = /^(?:(?:systemd|docker):)?[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}$/;
const WORKLOAD = /^(deployment|statefulset|daemonset)\/[a-z0-9][a-z0-9.-]{0,127}$/;
const K8S_OBJECT = /^(deployment|statefulset|service|configmap)\/[a-z0-9][a-z0-9.-]{0,127}$/;
const IMAGE = /^[A-Za-z0-9][A-Za-z0-9._\/:@-]{0,255}$/;
const SINCE = /^[1-9][0-9]{0,3}[smhd]$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const VERSION = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const SITE = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._'&-]{0,99}$/u;
const COMMAND_PART_MAX = 500;

/** Names that read as a secret: their values are written but their names are not listed back. */
export const SECRET_NAME = /secret|passw|token|credential|private[_-]?key|api[_-]?key|auth/i;

const kinds = {
  name: (v) => typeof v === 'string' && NAME.test(v),
  hostTarget: (v) => typeof v === 'string' && HOST_TARGET.test(v),
  workload: (v) => typeof v === 'string' && WORKLOAD.test(v),
  k8sObject: (v) => typeof v === 'string' && K8S_OBJECT.test(v),
  replicas: (v) => Number.isInteger(v) && v >= 0 && v <= 50,
  index: (v) => Number.isInteger(v) && v >= 0 && v <= 49,
  image: (v) => typeof v === 'string' && IMAGE.test(v) && !v.startsWith('-'),
  version: (v) => typeof v === 'string' && VERSION.test(v) && v !== 'latest',
  since: (v) => typeof v === 'string' && SINCE.test(v),
  tail: (v) => Number.isInteger(v) && v >= 1 && v <= 500,
  env: (v) =>
    v !== null &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.keys(v).length > 0 &&
    Object.keys(v).length <= 50 &&
    Object.entries(v).every(
      ([k, x]) => ENV_KEY.test(k) && typeof x === 'string' && x.length <= 2000 && !x.includes('\0'),
    ),
  unset: (v) =>
    Array.isArray(v) &&
    v.length > 0 &&
    v.length <= 50 &&
    new Set(v).size === v.length &&
    v.every((k) => typeof k === 'string' && ENV_KEY.test(k)),
  dataRead: (v) => typeof v === 'string' && NAME.test(v),
  site: (v) => typeof v === 'string' && SITE.test(v) && !v.includes('--'),
  alertState: (v) => v === 'open' || v === 'all',
  rows: (v) => Number.isInteger(v) && v >= 1 && v <= 20,
  argv: (v) =>
    Array.isArray(v) &&
    v.length > 0 &&
    v.length <= 40 &&
    v.every((p) => typeof p === 'string' && p.length > 0 && p.length <= COMMAND_PART_MAX),
};

const SHAPES = {
  name: 'a letter or digit then letters, digits, dot, dash or underscore',
  hostTarget: '[systemd:|docker:]<unit or container name>',
  workload: '<deployment|statefulset|daemonset>/<lower-case name>',
  k8sObject: '<deployment|statefulset|service|configmap>/<lower-case name>',
  replicas: 'a whole number from 0 to 50',
  index: 'a whole number from 0 to 49',
  image: 'an image reference such as registry/app:tag',
  version: 'an image tag of 1 to 128 letters, digits, _ . -, not starting with . or -, and not latest (a deploy and its rollback name one image), such as v1.4.2 or 2024-12-01.3',
  since: 'a number and one of s, m, h, d, such as 30m',
  tail: 'a whole number from 1 to 500',
  env: 'an object of 1 to 50 NAME: "value" pairs',
  unset: 'a list of 1 to 50 different variable names',
  dataRead: 'the name of a listed read',
  site: "a site's id or part of its name: letters, digits, spaces and . _ ' & - (up to 100)",
  alertState: 'open or all',
  rows: 'a whole number from 1 to 20',
  argv: 'a list of 1 to 40 non-empty strings, one per argument',
};

/**
 * The parameters of one action, checked against its table `{ key: [kind, required] }`: an unknown
 * key, a missing required one or a malformed one is refused naming the key and the valid shape.
 */
export function paramsOf(action, params, table) {
  for (const key of Object.keys(params)) {
    if (!(key in table)) {
      throw new AgentRefusal(
        'AGENT_PARAM_UNKNOWN',
        `${action} takes ${Object.keys(table).join(', ') || 'no parameters'}, not "${key}"`,
      );
    }
  }
  const out = {};
  for (const [key, [kind, required]] of Object.entries(table)) {
    const value = params[key];
    if (value === undefined) {
      if (required) {
        throw new AgentRefusal('AGENT_PARAM_INVALID', `${action} needs "${key}": ${SHAPES[kind]}`);
      }
      continue;
    }
    if (!kinds[kind](value)) {
      throw new AgentRefusal(
        'AGENT_PARAM_INVALID',
        `${action} "${key}" is not valid; expected ${SHAPES[kind]}`,
      );
    }
    out[key] = value;
  }
  return out;
}

/**
 * What a `set_env` changes: `env` sets, `unset` removes by name, at least one of the two, and a name
 * in both is refused; a `secret://<name>` value becomes the value the machine holds before any write.
 */
export function envChangeOf(p, ctx) {
  const unset = p.unset ?? [];
  if (!p.env && !p.unset) {
    throw new AgentRefusal('AGENT_PARAM_INVALID', `set_env needs "env" (${SHAPES.env}) or "unset" (${SHAPES.unset}), or both`);
  }
  const both = unset.filter((k) => k in (p.env ?? {}));
  if (both.length) {
    throw new AgentRefusal('AGENT_PARAM_INVALID', `set_env names ${both.filter((k) => !SECRET_NAME.test(k)).join(', ') || 'a variable'} in both "env" and "unset"; a variable is set or unset, not both`);
  }
  const resolved = resolveHeldSecrets(p.env ?? {}, ctx.server, ctx.env);
  if (resolved.code) throw new AgentRefusal(resolved.code, resolved.detail);
  return { set: resolved.set, unset };
}

/** The target must be one the host's operator listed for this machine; anything else is refused by name. */
export function targetAllowed(server, target) {
  if (!server.targets.includes(target)) {
    throw new AgentRefusal(
      'AGENT_TARGET_NOT_ALLOWED',
      `${target} is not one of the targets this agent was configured to touch on ${server.name}${server.service ? ` for service ${server.service}` : ''}`,
    );
  }
  return target;
}

export function effectiveScope(server, held) {
  return held?.scope ?? server.scope;
}

/**
 * The machine as one command may see it. Where the host listed the machine's services, the command's
 * service must be one of them and only that service's targets are reachable; the machine's own list
 * is the union, never what a command gets. A machine that lists no services keeps its one list.
 */
export function scopeToService(server, service) {
  if (!server.services) return server;
  if (!service) {
    throw new AgentRefusal(
      'AGENT_SERVICE_REQUIRED',
      `${server.name} is shared by services (${Object.keys(server.services).join(', ')}); the command names none`,
    );
  }
  const held = server.services[service];
  if (!held) {
    throw new AgentRefusal(
      'AGENT_SERVICE_NOT_HELD',
      `${service} is not a service this agent was configured to serve on ${server.name} (${Object.keys(server.services).join(', ')})`,
    );
  }
  const scope = effectiveScope(server, held);
  return {
    ...server,
    targets: held.targets,
    service,
    ...(scope ? { scope } : {}),
    // a service's own scripts and reads replace the machine's, never add to them
    ...(held.scripts ? { scripts: held.scripts } : {}),
    ...(held.reads ? { reads: held.reads } : {}),
    dataReads: held.dataReads,
  };
}

export const unsupported = (kind, action) =>
  new AgentRefusal(
    'AGENT_ACTION_UNSUPPORTED',
    `the agent has no ${action} for a ${kind} machine; the actions it runs there are listed in its executor`,
  );
