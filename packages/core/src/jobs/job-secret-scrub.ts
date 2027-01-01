import { parseSecretRef } from '@forge/contracts/project-config';
import { scrubSecretsDeep } from '@forge/observability';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { jobEvents, jobs } from '../db/schema.js';
import { projectSecrets } from '../db/schema-project-config.js';
import { appendJobEvent } from './intervention-event.js';
import { jobsPorts } from './ports.js';

const SECRET_RESOLVE_KIND = 'secret_resolve' as const;

export interface SecretResolveAudit {
  environment: string;
  profile: string;
  refs: string[];
  tokenId: string;
  deviceId: string | null;
}

/** A testing-secrets resolve, on the job's event log: the row commits before any value leaves, and
 *  it is the row the scrubber reads to know what this job holds. */
export async function recordSecretResolve(jobId: string, audit: SecretResolveAudit): Promise<void> {
  await db.transaction((tx) => appendJobEvent(tx, jobId, SECRET_RESOLVE_KIND, { ...audit }));
}

// the audit row names refs, never values, so a value rotated after it was handed out is
// known only here; the row is what survives a restart, at the value the vault holds now.
const handedOut = new Map<string, Set<string>>();
const HANDED_OUT_JOBS_KEPT = 2000;

export function rememberHandedOut(jobId: string, values: readonly string[]): void {
  const held = handedOut.get(jobId) ?? new Set<string>();
  for (const v of values) held.add(v);
  handedOut.delete(jobId);
  handedOut.set(jobId, held);
  for (const oldest of handedOut.keys()) {
    if (handedOut.size <= HANDED_OUT_JOBS_KEPT) break;
    handedOut.delete(oldest);
  }
}

async function resolvedRefsByJob(jobIds: readonly string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (jobIds.length === 0) return out;
  const rows = await db
    .select({ jobId: jobEvents.jobId, projectId: jobs.projectId, data: jobEvents.data })
    .from(jobEvents)
    .innerJoin(jobs, eq(jobs.id, jobEvents.jobId))
    .where(and(inArray(jobEvents.jobId, [...jobIds]), eq(jobEvents.kind, SECRET_RESOLVE_KIND)));
  for (const row of rows) {
    const refs = (row.data as Partial<SecretResolveAudit>).refs ?? [];
    const key = `${row.jobId}|${row.projectId}`;
    const held = out.get(key) ?? new Set<string>();
    for (const r of refs) held.add(r);
    out.set(key, held);
  }
  return out;
}

async function currentValues(projectId: string, refs: ReadonlySet<string>): Promise<string[]> {
  const wanted = [...refs].map(parseSecretRef).filter((r) => r !== null);
  if (wanted.length === 0) return [];
  // a core that cannot decrypt cannot know the values; it refuses the output rather than
  // storing it unscrubbed.
  if (!jobsPorts().vault.isVaultConfigured()) {
    throw new Error(
      'job output unscrubbable: this job resolved testing secrets and INTEGRATION_MASTER_KEY is not set, so their values cannot be read to scrub its output',
    );
  }
  const rows = await db
    .select({
      scope: projectSecrets.scope,
      name: projectSecrets.name,
      enc: projectSecrets.valueEnc,
    })
    .from(projectSecrets)
    .where(
      and(
        eq(projectSecrets.projectId, projectId),
        inArray(
          projectSecrets.scope,
          wanted.map((w) => w.scope),
        ),
      ),
    );
  const names = new Set(wanted.map((w) => `${w.scope}/${w.name}`));
  const shared = await jobsPorts().orgSecretValues(projectId, refs);
  return [
    ...rows.filter((r) => names.has(`${r.scope}/${r.name}`)).map((r) => r.enc),
    ...shared,
  ].map((enc) => jobsPorts().vault.decryptSecret(enc));
}

// the fields of a stored credential that say where and how to sign in rather than who: the
// runner leaves the same ones unredacted in what `judge-login exec` prints (`exec.rs:NOT_SECRET`).
const NOT_SECRET_FIELDS = new Set([
  'kind',
  'host',
  'port',
  'url',
  'endpoint',
  'protocol',
  'loginRoute',
  'tokenPath',
  'signInOrigin',
  'storageOrigin',
]);
const ACCOUNT_FIELDS = ['username', 'email', 'login', 'user'];

/**
 * A held value and, where it is a JSON document (an account set, a project's own JSON account),
 * every string inside it but a `NOT_SECRET_FIELDS` one, and `<account>:<password>`, as the runner
 * redacts them; a part shorter than `SCRUB_MIN_SECRET_LENGTH` the scrubber itself passes over.
 */
function partsOf(value: string): string[] {
  const out = [value];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return out;
  }
  const walk = (v: unknown, key: string): void => {
    if (typeof v === 'string') {
      if (!NOT_SECRET_FIELDS.has(key)) out.push(v);
    } else if (Array.isArray(v)) {
      for (const inner of v) walk(inner, key);
    } else if (v && typeof v === 'object') {
      for (const [k, inner] of Object.entries(v)) walk(inner, k);
    }
  };
  walk(parsed, '');
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const o = parsed as Record<string, unknown>;
    const account = ACCOUNT_FIELDS.map((k) => o[k]).find((a) => typeof a === 'string');
    if (account && typeof o.password === 'string') out.push(`${account}:${o.password}`);
  }
  return out;
}

/** The values to take out, each with its parts, the longest first so a whole one goes whole. */
const withParts = (values: Iterable<string>): string[] =>
  [...new Set([...values].flatMap(partsOf))].sort((a, b) => b.length - a.length);

// testing-secrets/scrub after:audit — the values a job was handed are taken back out of
// everything its box posts, before the row is stored or broadcast
async function secretsHeldByJobs(jobIds: readonly string[]): Promise<string[]> {
  const values = new Set<string>();
  for (const id of jobIds) for (const v of handedOut.get(id) ?? []) values.add(v);
  for (const [key, refs] of await resolvedRefsByJob(jobIds)) {
    const projectId = key.split('|')[1] ?? '';
    for (const v of await currentValues(projectId, refs)) values.add(v);
  }
  return [...values];
}

/** Everything a box posts, through the whole secret scrubber plus the testing-secret values its jobs were handed. */
export async function scrubJobOutput<T>(jobIds: readonly string[], data: T): Promise<T> {
  return scrubSecretsDeep(data, withParts(await secretsHeldByJobs(jobIds)));
}

/**
 * What a session posts: its jobs' testing secrets, and those it read itself as a run a master
 * declared (`project-config/testing-secrets.ts`), which no job holds. `read` is the refs its audit
 * rows name, by project, so a restart still knows what the session holds.
 */
export async function scrubSessionSecrets<T>(
  session: {
    id: string;
    jobIds: readonly string[];
    read: ReadonlyArray<{ projectId: string; refs: readonly string[] }>;
  },
  data: T,
): Promise<T> {
  const values = new Set(await secretsHeldByJobs([...session.jobIds, session.id]));
  for (const { projectId, refs } of session.read) {
    for (const v of await currentValues(projectId, new Set(refs))) values.add(v);
  }
  return scrubSecretsDeep(data, withParts(values));
}

export async function jobsOfSession(sessionId: string): Promise<string[]> {
  const rows = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(eq(jobs.agentSessionId, sessionId));
  return rows.map((r) => r.id);
}
