import { observedReading, type PageReading } from '../db/observed-reads.js';
import {
  type DeploymentRecord,
  type DeploymentStatus,
  describeProbeReading,
  PROBE_TIMEOUT_MS,
  readRuntimeProbe,
  type TargetedDeployAdapter,
} from '../integrations/deploy/index.js';
import {
  decryptConnectionSecrets,
  effectiveConfig,
  getIntegration,
  heldBindingWithConnection,
} from '../integrations/index.js';
import { isRefusal } from '../lib/refusal.js';
import { deployAdapterForBinding } from './deploy-adapters/index.js';
import {
  type EnvironmentState,
  environmentStateSchema,
  type ProbeOutcomeState,
  type RecordedEnvironmentState,
} from './environment-state-schema.js';
import type { NamedEnvironment } from './release-path.js';
import { type EnvironmentDeclaration, GITLESS_PROVIDERS, type ProjectDocument } from './schema.js';

type RuntimeProbe = NonNullable<EnvironmentDeclaration['verification']>['runtime'][number];
type UnknownCause = Extract<EnvironmentState, { state: 'unknown' }>['reason']['cause'];

const PLATFORM_TIMEOUT_MS = 10_000;

interface EnvironmentStateContext {
  readonly sourceType: ProjectDocument['source']['type'];
}

const STATE_OF: Readonly<Record<DeploymentStatus, RecordedEnvironmentState['state']>> = {
  queued: 'deploying',
  running: 'deploying',
  succeeded: 'deployed',
  failed: 'failed',
  cancelled: 'cancelled',
};

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

function sameIdentity(identifies: RuntimeProbe['identifies'], recorded: string, read: string) {
  if (identifies === 'artifact') return recorded === read;
  const a = recorded.toLowerCase();
  const b = read.toLowerCase();
  return a.length >= b.length ? a.startsWith(b) && b.length >= 7 : b.startsWith(a);
}

async function runProbe(probe: RuntimeProbe, record: DeploymentRecord): Promise<ProbeOutcomeState> {
  const where = { url: probe.url, identifies: probe.identifies };
  const seen = await readRuntimeProbe(probe, { timeoutMs: PROBE_TIMEOUT_MS });
  if (seen.kind !== 'value') {
    return { ...where, status: 'unreachable', error: clip(describeProbeReading(probe, seen), 500) };
  }
  const recorded = probe.identifies === 'source' ? record.sourceRevision : record.artifact?.id;
  if (!recorded) {
    const what = probe.identifies === 'source' ? 'source revision' : 'artifact';
    return {
      ...where,
      status: 'uncompared',
      observed: seen.value,
      error: clip(`deployment ${record.id} records no ${what} to compare with`, 500),
    };
  }
  return sameIdentity(probe.identifies, recorded, seen.value)
    ? { ...where, status: 'confirmed', observed: seen.value }
    : { ...where, status: 'mismatch', observed: seen.value, expected: recorded };
}

function evidenceOf(probes: readonly ProbeOutcomeState[]): RecordedEnvironmentState['evidence'] {
  const has = (status: ProbeOutcomeState['status']) => probes.some((p) => p.status === status);
  if (has('mismatch')) return 'runtime-mismatch';
  if (has('unreachable')) return 'runtime-unreachable';
  if (has('confirmed')) return 'runtime-confirmed';
  return 'deployment-record';
}

function sourceOf(
  record: DeploymentRecord,
  ctx: EnvironmentStateContext,
): RecordedEnvironmentState['source'] {
  if (record.sourceRevision !== null) return { kind: 'revision', revision: record.sourceRevision };
  return ctx.sourceType === 'git' ? { kind: 'unrecorded' } : { kind: 'non-git' };
}

const unknown = (environment: string, cause: UnknownCause, message: string) =>
  environmentStateSchema.parse({
    environment,
    state: 'unknown',
    evidence: 'none',
    reason: { cause, message: clip(message, 1000) },
  });

const why = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function latestRecord(
  projectId: string,
  environment: string,
  bindingId: string,
): Promise<
  | { ok: true; record: DeploymentRecord; bound: TargetedDeployAdapter }
  | { ok: false; state: EnvironmentState }
> {
  let bound: TargetedDeployAdapter | null;
  try {
    bound = await deployAdapterForBinding(projectId, bindingId, PLATFORM_TIMEOUT_MS);
  } catch (err) {
    if (!isRefusal(err)) {
      return { ok: false, state: unknown(environment, 'adapter-error', why(err)) };
    }
    return {
      ok: false,
      state: unknown(
        environment,
        'binding-refused',
        err.refusals.map((r) => `${r.code}: ${r.detail}`).join('; '),
      ),
    };
  }
  if (!bound) {
    const message = `BINDING_NOT_FOUND: environment \`${environment}\` deploys through binding ${bindingId}, which this project does not hold`;
    return { ok: false, state: unknown(environment, 'binding-refused', message) };
  }
  try {
    const seen = await observedReading(
      `deploy-record:${projectId}:${bindingId}:${JSON.stringify(bound.target)}`,
      async () => ({ record: await bound.adapter.latestDeployment(bound.target) }),
      undefined,
      undefined,
      recordNotYetObserved(environment),
    );
    if (!('record' in seen)) {
      const message = `environment \`${environment}\`'s deploy state has not been observed yet: its first reading is being read in the background`;
      return { ok: false, state: unknown(environment, 'adapter-error', message) };
    }
    const { record } = seen;
    if (record) return { ok: true, record, bound };
    const message = `binding ${bindingId} reports no deployment of this environment's target`;
    return { ok: false, state: unknown(environment, 'no-record', message) };
  } catch (err) {
    return { ok: false, state: unknown(environment, 'adapter-error', why(err)) };
  }
}

const recordNotYetObserved = (
  environment: string,
): PageReading<{ record: DeploymentRecord | null } | { unobserved: true }> => ({
  what: `${environment}: deploy state`,
  unobserved: () => ({ unobserved: true }),
});

const NO_RECORD_TO_COMPARE =
  'deployed outside Forge, so no deployment record holds a commit to compare with';

/**
 * What an environment deployed outside Forge serves, read through its own source probes: every one
 * answering, and all naming one commit, reads \`serving\` that commit; anything less says what each
 * answered (adminhub-api's \`stg\`, 2026-10-30, read \`unknown\` beside a probe answering its commit).
 */
async function readExternalProbes(
  environment: string,
  probes: readonly RuntimeProbe[],
): Promise<EnvironmentState> {
  const seen = await Promise.all(
    probes.map((p) => readRuntimeProbe(p, { timeoutMs: PROBE_TIMEOUT_MS })),
  );
  const readings = seen.map((r, i) => describeProbeReading(probes[i] as RuntimeProbe, r));
  const commits = seen.map((r) => (r.kind === 'value' ? r.value.toLowerCase() : null));
  const [first] = commits;
  const agreed =
    first && /^[0-9a-f]{7,40}$/.test(first) && commits.every((c) => c === first) ? first : null;
  if (agreed === null) {
    return unknown(
      environment,
      'probe-unread',
      `environment \`${environment}\`'s source probe answered no one commit: ${readings.join('; ')}`,
    );
  }
  return environmentStateSchema.parse({
    environment,
    state: 'serving',
    evidence: 'runtime-probe',
    source: { kind: 'revision', revision: agreed },
    probes: probes.map((p) => ({
      url: p.url,
      identifies: p.identifies,
      status: 'uncompared',
      observed: agreed,
      error: NO_RECORD_TO_COMPARE,
    })),
  });
}

type StoreRow = { code?: unknown; version?: unknown; publishedAt?: unknown };

/**
 * What a store that keeps no deployment serves, read live off the store itself; null where the
 * binding is no such store, so its deployment record is read instead.
 */
async function readPublishedStore(
  projectId: string,
  environment: string,
  bindingId: string,
): Promise<EnvironmentState | null> {
  const pair = await heldBindingWithConnection(bindingId);
  if (!pair || pair.binding.projectId !== projectId || !pair.binding.active) return null;
  const decl = getIntegration(pair.binding.provider);
  if (!decl?.storefrontTarget || !GITLESS_PROVIDERS.includes(decl.provider)) return null;
  const config = effectiveConfig<Record<string, unknown>>(pair);
  const shop = typeof config.shop === 'string' ? config.shop : null;
  const unreached = (why: string) =>
    unknown(
      environment,
      'adapter-error',
      `the ${decl.provider} store \`${shop ?? 'unnamed'}\` of environment \`${environment}\` could not be read (${why}): bind it again, by reconnecting the connection behind binding ${bindingId} with a token of that store`,
    );
  let target: Record<string, unknown>;
  try {
    target = await decl.storefrontTarget({
      connectionId: pair.connection.id,
      config,
      readSecrets: () => decryptConnectionSecrets(pair.connection),
    });
  } catch (err) {
    return unreached(why(err));
  }
  if (target.backendResolvedLive !== true || !shop) {
    return unreached(String(target.backendUnresolvedBecause ?? 'the binding names no shop'));
  }
  return environmentStateSchema.parse({
    environment,
    state: 'published',
    evidence: 'store-read',
    store: {
      provider: decl.provider,
      shop,
      storeId: typeof config.storeId === 'string' ? config.storeId : null,
      repoPath: typeof config.path === 'string' ? config.path : null,
    },
    workflows: (target.workflows as StoreRow[])
      .filter((w) => typeof w.code === 'string' && w.publishedAt)
      .slice(0, 500)
      .map((w) => ({
        code: w.code,
        version: typeof w.version === 'number' ? w.version : null,
        publishedAt: typeof w.publishedAt === 'string' ? w.publishedAt : null,
      })),
  });
}

/** What one declared environment runs now, read off its deployment record. */
export async function readEnvironmentState(
  projectId: string,
  document: ProjectDocument,
  env: NamedEnvironment,
): Promise<EnvironmentState> {
  const { name: environment, declaration: decl } = env;
  const ctx: EnvironmentStateContext = { sourceType: document.source.type };
  if ('mode' in decl.deployment) {
    const source = (decl.verification?.runtime ?? []).filter((p) => p.identifies === 'source');
    if (source.length > 0) return readExternalProbes(environment, source);
    return unknown(
      environment,
      'external',
      `environment \`${environment}\` is deployed outside Forge, with no binding to read and no source probe declared`,
    );
  }
  const store = await readPublishedStore(projectId, environment, decl.deployment.binding);
  if (store !== null) return store;
  const latest = await latestRecord(projectId, environment, decl.deployment.binding);
  if (!latest.ok) return latest.state;
  const { record, bound } = latest;
  const probes = await Promise.all(
    (decl.verification?.runtime ?? []).map((p) => runProbe(p, record)),
  );
  return environmentStateSchema.parse({
    environment,
    state: STATE_OF[record.status],
    evidence: evidenceOf(probes),
    deployment: {
      id: record.id,
      provider: bound.adapter.provider,
      status: record.status,
      at: record.at,
    },
    artifact: record.artifact,
    source: sourceOf(record, ctx),
    ...(probes.length > 0 ? { probes } : {}),
  });
}
