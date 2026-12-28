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
// Who asked is `owner-forge-act.ts:ownerOfMessage`'s record of his message, quoted into the reason the revision is kept with (`project_config_changes`, read at GET /api/projects/:id/config/changes); his own account must hold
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

/**
 * How a setting reads to him, one table. A setting a person says in plain words has its own wording
 * by its place, one for each value it takes; every other setting reads as its group of the document,
 * so a setting the document gains has a wording the day it is added, or `wordsOfConfigGroup` refuses
 * it and the test over the schema's own groups (`owner-config-act.test.ts`) goes red.
 */
const SAYS: Record<string, (now: unknown) => string | null> = {
  'release.approval.required': (now) =>
    now === false
      ? 'releases of this project now go out on their own once the work is done, with nobody asked to approve first'
      : now === true
        ? 'every release of this project now waits for approval before it goes out'
        : null,
  'plan.approval.required': (now) =>
    now === false
      ? 'a plan no longer needs approval before work on it starts'
      : now === true
        ? 'a plan now needs approval before work on it starts'
        : null,
  'delivery.verdictsRequired': (now) =>
    now === false
      ? 'a release no longer waits for a passing verdict on each criterion'
      : now === true
        ? 'a release now waits for a passing verdict on each criterion'
        : null,
  'steward.enabled': (now) =>
    now === false
      ? 'Forge no longer reviews this project\u2019s work between its steps on its own'
      : now === true
        ? 'Forge now reviews this project\u2019s work between its steps on its own'
        : null,
  'compute.enabled': (now) =>
    now === false
      ? 'the assistant may no longer run a computation over this project\u2019s data'
      : now === true
        ? 'the assistant may now run a computation over this project\u2019s data'
        : null,
};

/** What each group of the project document governs, in the words he would use for it. */
export const CONFIG_GROUP_WORDS: Record<string, string> = {
  project: 'the project\u2019s own details',
  source: 'where the project\u2019s code comes from',
  workspace: 'how work on the project is set up',
  validation: 'how a change is checked before it lands',
  environments: 'the project\u2019s environments',
  promotions: 'how changes move from one branch to the next',
  plan: 'whether a plan needs approval',
  release: 'how the project\u2019s releases run',
  surfaces: 'how changed files are sorted by area',
  delivery: 'what delivery asks of an issue before it is released',
  workflows: 'the project\u2019s workflows',
  contracts: 'who approves the project\u2019s contracts',
  sensitiveData: 'what of the project\u2019s content may leave for an outside provider',
  compute: 'whether the assistant may run a computation over the project\u2019s data',
  requirements: 'how requirements are judged ready',
  approvals: 'which steps wait on a person',
  feedback: 'how long a fixed report waits to be confirmed',
  preview: 'how a run\u2019s live preview starts',
  productDecider: 'who answers the project\u2019s product questions',
  decisionVenue: 'where a person is asked for a decision: a direct message or one room thread',
  fastLane: 'which changes may take the fast lane',
  steward: 'whether Forge reviews the project\u2019s work between its steps on its own',
  contentLanguage: 'the language the project\u2019s text is written in',
  keepTermsInEnglish: 'the terms kept in English',
  userFacingCodes: 'the codes the project\u2019s people read as their own',
  technicalChannel: 'where agents raise what they need from the owner',
  testProject: 'whether the project is a test kept off the rooms people read',
  waitReminder: 'the morning reminder of what still waits',
  agentDeny: 'which acts the room agents are kept from',
  actingSecrets: 'which secrets the project\u2019s runs act with',
  productionRead: 'which secret and role read production',
  serviceReads: 'which read-only checks may be run on the project\u2019s services',
  security: 'which security checks the project runs',
  execution: 'which plugin version and which connectors the project\u2019s work runs with',
};

/** Groups whose wording is a plural noun, so the plain line says "were changed". */
const PLURAL_GROUPS: ReadonlySet<string> = new Set(['project', 'environments', 'workflows']);

/** The keys of the document no setting of his changes: its schema, its version, and the gates, which only their own door writes. */
export const CONFIG_GROUPS_NOT_SET = ['$schema', 'version', 'gates'] as const;

/** How one changed setting reads to him, or the refusal that it has no wording: its group is not in the table. */
export function wordsOfSetting(path: string, now: unknown): string {
  const own = SAYS[path]?.(now);
  if (own) return own;
  const group = path.split('.')[0] as string;
  if (group === 'gates') {
    throw new Error(
      `owner-config-act: ${path} is a gate, which is written only at its own door (config.gates_write, PUT /api/projects/:id/gates), never as a setting`,
    );
  }
  const words = CONFIG_GROUP_WORDS[group];
  if (!words) {
    throw new Error(
      `owner-config-act: ${path} has no plain wording: add its group "${group}" to CONFIG_GROUP_WORDS`,
    );
  }
  return `${words} ${PLURAL_GROUPS.has(group) ? 'were' : 'was'} changed`;
}

/** What to tell him of what changed: each setting in its plain wording, said once; nothing changed says so. */
export function toldOf(changed: readonly ConfigChange[]): string {
  const said = [...new Set(changed.map((c) => wordsOfSetting(c.path, c.now)))];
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
  reason: string | undefined,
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
  // his words are what the change rests on: one that cites none is refused by name, nothing written
  if (!reason || reason.trim().length === 0) {
    return no(
      'SUPPORT_FORGE_ACT_SHAPE',
      '/message',
      'a change to the project document is recorded with the reason it was made on, his own message quoted, and this one has none to quote. Nothing was done',
    );
  }
  // told before the write: a setting with no plain wording stops here, with nothing written
  const recorded = toldOf(changed);
  // the revision he read where the agent names one, else the one read here: a move in between is the door's STALE_BASE
  const written = await writeProjectConfig({
    ...at,
    agency: 'human',
    baseRevision: input.baseRevision ?? held.revision,
    raw: document,
    change: { reason, paths: changed.map((c) => c.path) },
  });
  if (!written.ok) return { ok: false, refusals: written.refusals.map((r) => ({ ...r })) };
  return { ok: true, value: { key: input.item, recorded, changed } };
}
