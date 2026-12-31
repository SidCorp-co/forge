/** The production environment's state (`project-config/environment-state.ts`), read when asked and
 *  never stored: a commit on a row is wrong the moment the next deploy lands (ISS-1286). Neither
 *  this nor `collectReleaseBlockers`, which promises no outbound request, calls the other. */

import { judgedOnOf } from '@forge/contracts/delivery-policy';
import type { ServedAt, ServingReading } from '@forge/contracts/releases';
import { observedReading, type PageReading } from '../db/observed-reads.js';
import type { JudgedOnReading } from '../issues/index.js';
import { longestSpelling } from '../messaging/verdict-identity.js';
import type { EnvironmentState, ProjectDocument } from '../project-config/index.js';
import {
  readEnvironmentState,
  readProjectDocument,
  readReleasePath,
} from '../project-config/index.js';
import type { Reading } from './provider-live.js';

export type { ServedAt, ServingReading } from '@forge/contracts/releases';
export { servedCommits } from '@forge/contracts/releases';

/** Each served commit beside everywhere it runs — `3c38c68` at A; `ea69715` at B and C — one
 *  commit answered whole by one source and abbreviated by another named once, whole. */
function servedClause(served: readonly ServedAt[]): string {
  const spelled = longestSpelling(served.map((s) => s.commit));
  const byCommit = new Map<string, string[]>();
  for (const s of served) {
    const commit = spelled(s.commit);
    byCommit.set(commit, [...(byCommit.get(commit) ?? []), s.where]);
  }
  return [...byCommit]
    .map(([commit, where]) => `\`${commit}\` at ${where.join(' and ')}`)
    .join('; ');
}

/** A reading that answered, whole: what is served where, when it was read, and what answered
 *  nothing. The one way every sentence about such a reading says it. */
export function servingClause(serving: Extract<ServingReading, { kind: 'serving' }>): string {
  const unread = serving.unread.length === 0 ? '' : ` (unread: ${serving.unread.join('; ')})`;
  return `${servedClause(serving.served)}, read at ${serving.readAt}${unread}`;
}

export function whyUncorroborated(serving: ServingReading): string {
  if (serving.kind === 'undeclared') {
    return `nothing here can read what this project is serving: ${serving.missing}.`;
  }
  if (serving.kind === 'unreadable') {
    return `nothing could be read from what this project answers through — ${serving.why}`;
  }
  return 'a reading answered, so nothing was uncorroborated.';
}

const NO_ROUTE =
  'declare a runtime probe on the production environment (`verification.runtime`, `"identifies": "source"`), or deploy it through a binding whose platform records the commit it built';

/** A recorded state, read into what it says is served: each probe that answered an identity, and
 *  the record's own commit once the deployment has finished. */
function fromState(
  state: Exclude<EnvironmentState, { state: 'unknown' | 'published' }>,
  readAt: string,
): ServingReading {
  const served: ServedAt[] = [];
  const unread: string[] = [];
  for (const probe of state.probes ?? []) {
    if (probe.status === 'unreachable') unread.push(probe.error);
    else served.push({ commit: probe.observed, where: probe.url });
  }
  if (state.state === 'serving') {
    // probes deployed outside Forge answer; no record stands beside them
    if (served.length === 0) {
      return { kind: 'unreadable', why: unread.join('; '), hosts: [], readAt };
    }
    return { kind: 'serving', served, unread, readAt };
  }
  const record = `${state.deployment.provider} deployment ${state.deployment.id} of environment \`${state.environment}\` (${state.deployment.status}, ${state.deployment.at})`;
  if (state.state === 'deployed' && state.source.kind === 'revision') {
    served.push({ commit: state.source.revision, where: record });
  } else if (state.state !== 'deployed') {
    unread.push(`${record} is not a finished deployment, so it names nothing served`);
  } else {
    unread.push(`${record} records no commit`);
  }
  if (served.length === 0) {
    return { kind: 'unreadable', why: unread.join('; '), hosts: [record], readAt };
  }
  return { kind: 'serving', served, unread, readAt };
}

/**
 * What the environment the project names as where its releases are judged (`delivery.judgedOn`,
 * REQ-36 BC-18) serves now, one whole commit, or why that cannot be said; null where it names none.
 */
export async function servedOnJudgedOn(
  projectId: string,
): Promise<{ name: string; served: Reading<string> } | null> {
  const held = await readProjectDocument(projectId);
  const name = judgedOnOf(held?.document.delivery);
  if (!held || name === null) return null;
  return { name, served: await servedOnEnvironment(projectId, name, held.document) };
}

/**
 * What one environment the project document declares, by its own name for it, serves now: one whole
 * commit, or why that cannot be said. The same reading the judged-on environment is read through,
 * for any environment (a support room's promise, ISS-1012).
 */
export async function servedOnEnvironment(
  projectId: string,
  name: string,
  document?: ProjectDocument,
): Promise<Reading<string>> {
  const held = document ?? (await readProjectDocument(projectId))?.document;
  const declaration = held?.environments[name];
  if (!held || !declaration) {
    return { ok: false, why: `the project document declares no \`${name}\`` };
  }
  const state = await readEnvironmentState(projectId, held, { name, declaration });
  if (state.state === 'unknown') return { ok: false, why: state.reason.message };
  const reading = readingOf(state, () => new Date(), NO_ROUTE);
  if (reading.kind === 'unreadable') return { ok: false, why: reading.why };
  if (reading.kind === 'undeclared') return { ok: false, why: reading.missing };
  const commits = [...new Set(reading.served.map((s) => s.commit.toLowerCase()))];
  const whole = commits.filter((c) => /^[0-9a-f]{40}$/.test(c));
  if (whole.length !== 1 || commits.some((c) => !whole[0]?.startsWith(c))) {
    return { ok: false, why: `it answers ${servedClause(reading.served)}, not one whole commit` };
  }
  return { ok: true, value: whole[0] as string };
}

/** The read is the server's: a caller's claim about what is deployed is not admissible here, for
 *  the reason it is not admissible in a release. */
export async function readServingNow(
  projectId: string,
  now: () => Date = () => new Date(),
): Promise<ServingReading> {
  const read = await readReleasePath(projectId);
  if (!read.ok) return { kind: 'undeclared', missing: read.reason, route: NO_ROUTE };
  const { production, document } = read.path;
  if (!production) {
    return {
      kind: 'undeclared',
      missing: 'the project document declares no production environment',
      route: 'declare an environment with `tier: "production"`',
    };
  }
  return observedReading(
    servingKey(projectId, production, document),
    async () =>
      readingOf(await readEnvironmentState(projectId, document, production), now, NO_ROUTE),
    undefined,
    undefined,
    notYetObserved(production.name, now),
  );
}

const notYetObserved = (environment: string, now: () => Date): PageReading<ServingReading> => ({
  what: `${environment}: deploy state and probe`,
  unobserved: () => ({
    kind: 'unreadable',
    why: `\`${environment}\` has not been observed yet: its first reading is being read in the background`,
    hosts: [],
    readAt: now().toISOString(),
  }),
});

/** What a reading of one environment is read from: the project, the environment and its declaration. */
const servingKey = (
  projectId: string,
  env: { name: string; declaration: unknown },
  document: ProjectDocument,
): string =>
  `serving:${projectId}:${env.name}:${document.source.type}:${JSON.stringify(env.declaration)}`;

/** A state read into what it says is served; an environment that cannot be read reads as such. */
function readingOf(state: EnvironmentState, now: () => Date, route: string): ServingReading {
  const readAt = now().toISOString();
  if (state.state === 'published') {
    const why = `the ${state.store.provider} store \`${state.store.shop}\` keeps no commit, so it names none it serves`;
    return { kind: 'unreadable', why, hosts: [], readAt };
  }
  if (state.state !== 'unknown') return fromState(state, readAt);
  if (
    state.reason.cause === 'adapter-error' ||
    state.reason.cause === 'no-record' ||
    state.reason.cause === 'probe-unread'
  ) {
    return { kind: 'unreadable', why: state.reason.message, hosts: [], readAt };
  }
  return { kind: 'undeclared', missing: state.reason.message, route };
}

/**
 * The environment the project names as where its changes are judged before release
 * (`delivery.judgedOn`, REQ-36 BC-18) and what it serves now, which an unreleased issue's runtime
 * verdicts are weighed against; or why that environment is not known.
 */
export async function readJudgedOnNow(
  projectId: string,
  now: () => Date = () => new Date(),
): Promise<JudgedOnReading> {
  const held = await readProjectDocument(projectId);
  const name = judgedOnOf(held?.document.delivery);
  if (!held || name === null) {
    return {
      kind: 'none',
      why: 'this project names no environment its changes are judged on (`delivery.judgedOn`)',
    };
  }
  const declaration = held.document.environments[name];
  if (!declaration) {
    return {
      kind: 'none',
      why: `\`delivery.judgedOn\` names \`${name}\`, which the project document does not declare`,
    };
  }
  const route = `declare a runtime probe on \`${name}\` (\`verification.runtime\`, \`"identifies": "source"\`), or deploy it through a binding whose platform records the commit it built`;
  const env = { name, declaration };
  const serving = await observedReading(
    servingKey(projectId, env, held.document),
    async () => readingOf(await readEnvironmentState(projectId, held.document, env), now, route),
    undefined,
    undefined,
    notYetObserved(name, now),
  );
  return { kind: 'read', name, serving };
}
