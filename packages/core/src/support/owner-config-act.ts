// The owner's word about how his project runs, made from his room as him (ISS-1487): "set this project
// to release on its own once the work is done" had a door only as `config.write`, which takes the
// WHOLE document back. An operations room's agent cannot read that document (`project-read.ts` is a
// channel agent's read, and scrubs secrets from what it hands), so it answered that a project admin
// had to do it, after the owner had asked. This act takes only what he changed: the settings, each by
// its place in the document. Core reads the document as it stands, as he does, changes exactly those
// and writes it through the document's own door (`project-config/service.ts:writeProjectConfig`), so
// the door's refusal (a stale revision, a shape it refuses) is passed on by its own code, and nothing
// else in the document moves.
//
// Who asked is `owner-forge-act.ts:ownerOfMessage`'s record of his message; his own account must hold
// project.admin, as the document's PUT asks. What the agent tells him is `told`: plain words with no
// setting's name, revision or message id; the settings as they were and are stand in `changed`, for the
// agent alone.

import type { SupportForgeActRequest } from '@forge/contracts/support-channel';
import { actorFor, permissionRefusalFor, projectResource } from '../permissions/index.js';
import { readProjectDocument, writeProjectConfig } from '../project-config/index.js';
import type { OpsOutcome } from './ops-types.js';
import { no } from './outcome.js';

/** One setting as it was and as it stands: for the agent's own reading, never said as it is. */
export interface ConfigChange {
  path: string;
  was: unknown;
  now: unknown;
}

/** What the act hands the agent: what to tell him, and what changed, exactly. */
export interface ConfigSet {
  key: string;
  recorded: string;
  changed: ConfigChange[];
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const SEGMENT = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const NEVER = new Set(['__proto__', 'constructor', 'prototype']);

/** How a setting reads to him, where it is one a person says in plain words. The rest are counted. */
const SAYS: Record<string, (now: unknown) => string | null> = {
  'release.approval.required': (now) =>
    now === false
      ? 'releases of this project now go out on their own once the work is done, with nobody asked to approve first'
      : now === true
        ? 'every release of this project now waits for approval before it goes out'
        : null,
};

/** What to tell him of what changed: the plain wording of each known setting, the rest counted. */
export function toldOf(changed: readonly ConfigChange[]): string {
  const said: string[] = [];
  let others = 0;
  for (const c of changed) {
    const words = SAYS[c.path]?.(c.now);
    if (words) said.push(words);
    else others += 1;
  }
  if (others > 0)
    said.push(
      others === 1
        ? 'one other setting of the project changed'
        : `${others} other settings of the project changed`,
    );
  return said.length > 0
    ? `${said.join('; ')}.`
    : 'nothing changed: every setting already stood as he asked.';
}

/** The settings of `document` named by `set`, as they stand after, and what each was. */
function apply(
  document: Json,
  set: NonNullable<SupportForgeActRequest['set']>,
): OpsOutcome<{ document: Json; changed: ConfigChange[] }> {
  const next = structuredClone(document);
  const changed: ConfigChange[] = [];
  for (const [i, { path, value }] of set.entries()) {
    const at = `/set/${i}`;
    const parts = path.split('.');
    const bad = parts.find((p) => !SEGMENT.test(p) || NEVER.has(p));
    if (bad !== undefined) {
      return no(
        'SUPPORT_FORGE_ACT_SHAPE',
        `${at}/path`,
        `"${path}" is not a place in the project document: name it dotted, each part a key as the document spells it (release.approval.required); "${bad}" is not one. Nothing was done`,
      );
    }
    if (value === undefined) {
      return no(
        'SUPPORT_FORGE_ACT_SHAPE',
        `${at}/value`,
        `${path} needs the value it is to stand as (false is one, so is an empty text). Nothing was done`,
      );
    }
    let at_: Json = next;
    for (const part of parts.slice(0, -1)) {
      const held = at_[part];
      if (held === undefined) at_[part] = {};
      else if (!isRecord(held)) {
        return no(
          'SUPPORT_FORGE_ACT_SHAPE',
          `${at}/path`,
          `${path} runs through ${part}, which is ${Array.isArray(held) ? 'a list' : 'a single value'} in this document, not a group of settings: config.set changes settings by their place; a list is written whole with config.write. Nothing was done`,
        );
      }
      at_ = at_[part] as Json;
    }
    const last = parts[parts.length - 1] as string;
    const was = at_[last];
    at_[last] = value;
    if (JSON.stringify(was) !== JSON.stringify(value)) changed.push({ path, was, now: value });
  }
  return { ok: true, value: { document: next, changed } };
}

/** Change the settings `input.set` names on project `at.projectId`, as `at.userId`, through the document's own door. */
export async function setProjectConfigAsOwner(
  input: SupportForgeActRequest,
  at: { projectId: string; userId: string },
): Promise<OpsOutcome<ConfigSet>> {
  const refused = await permissionRefusalFor(
    actorFor(at.userId),
    'project.admin',
    projectResource(at.projectId),
    'changing the project document',
  );
  if (refused) {
    return { ok: false, refusals: [{ code: refused.code, path: '/act', detail: refused.detail }] };
  }
  const held = await readProjectDocument(at.projectId);
  if (!held) {
    return no(
      'SUPPORT_FORGE_ACT_SHAPE',
      '/project',
      'this project declares no project document yet, so there is nothing to change one setting of: it is declared whole on its page. Nothing was done',
    );
  }
  const set = input.set;
  if (!set) throw new Error('owner-config-act: config.set reached its write with no set');
  const applied = apply(held.document as unknown as Json, set);
  if (!applied.ok) return applied;
  const { document, changed } = applied.value;
  if (changed.length === 0) {
    return { ok: true, value: { key: input.item, recorded: toldOf(changed), changed } };
  }
  // the revision he read where the agent names one, else the one read here: a move in between is the door's STALE_BASE
  const written = await writeProjectConfig({
    ...at,
    baseRevision: input.baseRevision ?? held.revision,
    raw: document,
  });
  if (!written.ok) return { ok: false, refusals: written.refusals.map((r) => ({ ...r })) };
  return { ok: true, value: { key: input.item, recorded: toldOf(changed), changed } };
}
