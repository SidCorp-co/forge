// The spec a k8s rollback restores (ISS-1847, REQ-126 BC-12). `kubectl rollout undo` reads the
// workload's ReplicaSets, which the scoped service account of a machine may not list, so the agent
// keeps its own record: before a change that alters a workload's pod template it saves that template,
// and `rollback` re-applies it with the same access, reading no ReplicaSet. The record is a local
// file under the agent's state dir (0600 in a 0700 directory, like every other local state the agent
// keeps); values in it, an env value included, never leave the machine. History gets names only.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRefusal, SECRET_NAME } from './params.mjs';

const DEFAULT_STATE = '/var/lib/forge-infra/state';

export const stateDirOf = (server) => server.stateDir ?? DEFAULT_STATE;

const pathOf = (server, target) =>
  join(stateDirOf(server), 'k8s-rollback', server.name.replace(/[^A-Za-z0-9._-]/g, '_'), `${target.replace(/[^A-Za-z0-9._-]/g, '__')}.json`);

function readRecord(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw new AgentRefusal('AGENT_ROLLBACK_RECORD_UNREADABLE', `the rollback record ${path} cannot be read (${e.code ?? e.message}); the agent's user needs read access to its state dir`);
  }
}

function put(path, text) {
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(path, text, { mode: 0o600 });
  chmodSync(path, 0o600);
}

/**
 * Saves `template` as the spec `target` rolls back to, before the change that alters it. Returns a
 * function that puts the earlier record back, for a change that then did not happen. An unwritable
 * state dir refuses the change by name, so nothing is altered that could not be undone.
 */
export function recordSpec(ctx, target, template, imageIds = {}) {
  const path = pathOf(ctx.server, target);
  const earlier = readRecord(path);
  try {
    put(path, `${JSON.stringify({ target, server: ctx.server.name, recordedAt: (ctx.now?.() ?? new Date()).toISOString(), template, imageIds })}\n`);
  } catch (e) {
    throw new AgentRefusal(
      'AGENT_ROLLBACK_RECORD_UNWRITABLE',
      `the spec of ${target} cannot be recorded in ${path} (${e.code ?? e.message}), so the change is not made: a rollback would have nothing to restore; give the agent's user a writable state dir (stateDir in this machine's config)`,
    );
  }
  return () => {
    try {
      if (earlier !== null) put(path, earlier);
    } catch {}
  };
}

/** The recorded spec of `target`, or a refusal naming what is missing. */
export function recordedSpec(ctx, target) {
  const path = pathOf(ctx.server, target);
  const text = readRecord(path);
  if (text === null) {
    throw new AgentRefusal(
      'AGENT_ROLLBACK_NO_RECORD',
      `no spec of ${target} is recorded on ${ctx.server.name} (expected ${path}): no set_env, set_command or deploy through this agent has changed it yet, so there is nothing to restore; rollback does not fall back to kubectl rollout undo`,
    );
  }
  let record;
  try {
    record = JSON.parse(text);
  } catch {}
  if (!record?.template || typeof record.template !== 'object') {
    throw new AgentRefusal('AGENT_ROLLBACK_NO_RECORD', `the record ${path} of ${target} holds no pod template, so there is nothing to restore; rollback does not fall back to kubectl rollout undo`);
  }
  return record;
}

const DIGEST = /@(sha256:[0-9a-f]{64})$/;
const repoOf = (ref) => (ref.includes('@') ? ref.slice(0, ref.indexOf('@')) : ref.replace(/:[^:/]*$/, ''));

/**
 * The template a rollback applies: a container named by a tag is pinned to the digest its pods ran
 * when the spec was recorded, since the tag may point elsewhere by now (ISS-2323, BC-9). One whose
 * record holds no repository digest is applied as named and listed in `byTagOnly`.
 */
export function keptOf(record) {
  const template = structuredClone(record.template);
  const digests = {};
  const byTagOnly = [];
  for (const c of template.spec?.containers ?? []) {
    const digest = DIGEST.exec(c.image)?.[1] ?? DIGEST.exec(record.imageIds?.[c.name] ?? '')?.[1];
    if (!digest) byTagOnly.push(c.name);
    else {
      digests[c.name] = digest;
      if (!c.image.includes('@')) c.image = `${repoOf(c.image)}@${digest}`;
    }
  }
  const images = Object.fromEntries((template.spec?.containers ?? []).map((c) => [c.name, c.image]));
  return { template, images, digests, byTagOnly };
}

/** The first container whose pods run another digest than the one kept, said; null where none does. */
export function mismatchOf(kept, running) {
  for (const [name, digest] of Object.entries(kept.digests)) {
    const ran = running?.[name];
    if (ran && !ran.endsWith(digest)) return `container ${name} was to run the kept image ${digest} and its pods run ${ran}`;
  }
  return null;
}

/** What the template holds, as names only: the image per container and the env names that are not secret-named. */
export function describeTemplate(template) {
  const containers = template.spec?.containers ?? [];
  const images = containers.map((c) => `${c.name}=${c.image}`).join(', ');
  const env = [...new Set(containers.flatMap((c) => (c.env ?? []).map((e) => e.name)))].filter((n) => !SECRET_NAME.test(n));
  return `images ${images}${env.length ? `; env names ${env.join(', ')}` : ''}`;
}
