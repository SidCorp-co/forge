// The two answers a ship owes in its first minutes (ISS-1638, owner 2026-12-06, REQ-122 BC-12): after
// a release's deploy has had about ten minutes, health answers, the smoke (the served build is the one
// shipped) passes, and Sentry holds no error first seen since the deploy. A break in any of them opens
// an urgent hotfix at once (`deploy-break-hotfix.ts`); nothing is undone. Production answering a server
// error, or serving a build that does not hold the shipped one, is a break (ISS-1682 c3). A reading that
// cannot be taken is `unread` and said on the run, never a pass and never a break: state never lies.
// Each release is weighed once; its answer is kept on the run (`metadata.postDeploy`).

import { and, gt, isNotNull, lte, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { pipelineRuns } from '../db/schema.js';
import { readProjectSentryIssues } from '../integrations/sentry/index.js';
import { logger } from '../lib/logger.js';
import { writeRunMetadata } from '../pipeline/index.js';
import { openDeployBreakHotfix } from './deploy-break-hotfix.js';
import { servedCarries, servedProductionCommit } from './provider-live.js';
import { recordUnrelatedReds } from './unrelated-red.js';

export const POST_DEPLOY_WINDOW_MS = 10 * 60_000;
/** A release shipped longer ago than this is no longer a fresh ship: it is not weighed late. */
const WEIGH_WITHIN_MS = 6 * 60 * 60_000;

export type WindowReading =
  | { state: 'ok' }
  | { state: 'broke'; detail: string }
  | { state: 'unread'; detail: string };

export interface PostDeployFacts {
  runId: string;
  projectId: string;
  version: string;
  commit: string | null;
  releasedAt: Date;
}

export interface PostDeployReaders {
  health(f: PostDeployFacts): Promise<WindowReading>;
  smoke(f: PostDeployFacts): Promise<WindowReading>;
  errors(f: PostDeployFacts): Promise<WindowReading>;
}

/** What the three readings came to: what broke, what could not be read, and whether all are clear. Pure. */
export function weighPostDeploy(readings: Record<'health' | 'smoke' | 'errors', WindowReading>) {
  const entries = Object.entries(readings) as Array<[string, WindowReading]>;
  const broke = entries.flatMap(([k, r]) => (r.state === 'broke' ? [`${k}: ${r.detail}`] : []));
  const unread = entries.flatMap(([k, r]) => (r.state === 'unread' ? [`${k}: ${r.detail}`] : []));
  return { broke, unread, clear: broke.length === 0 && unread.length === 0 };
}

/** A probe production answered with a server error: the application is up enough to answer and is failing. */
const SERVER_ERROR = /answered HTTP 5\d\d/;

/**
 * Health from production's probe (ISS-1682 c3): an answer is ok, a server error (HTTP 5xx) is a
 * break, since production answered and is failing; a probe that did not answer or is not declared
 * is unread, as Forge may simply not reach it. Pure.
 */
export function healthOf(served: { ok: true } | { ok: false; why: string }): WindowReading {
  if (served.ok) return { state: 'ok' };
  return SERVER_ERROR.test(served.why)
    ? { state: 'broke', detail: `production answers a server error: ${served.why}` }
    : { state: 'unread', detail: `production's probe answered nothing: ${served.why}` };
}

/**
 * Smoke: production serves the shipped build, or one that descends from it (ISS-1682 c3). A served
 * build that does not hold the shipped commit is a break: what shipped is not what runs. Where the
 * source host cannot say whether it descends, it is unread.
 */
export function smokeOf(
  shipped: string,
  served: string,
  carries: { ok: true; value: boolean } | { ok: false; why: string } | null,
): WindowReading {
  if (served.toLowerCase().startsWith(shipped.toLowerCase().slice(0, 7))) return { state: 'ok' };
  if (!carries) return { state: 'unread', detail: 'no source host to compare the served build' };
  if (!carries.ok)
    return {
      state: 'unread',
      detail: `production serves ${served.slice(0, 12)}; whether it holds ${shipped.slice(0, 12)} could not be read: ${carries.why}`,
    };
  return carries.value
    ? { state: 'ok' }
    : {
        state: 'broke',
        detail: `production serves ${served.slice(0, 12)}, which does not hold the shipped ${shipped.slice(0, 12)}`,
      };
}

/** The readers a core runs by default: the served production commit, and the project's Sentry. */
export const defaultPostDeployReaders: PostDeployReaders = {
  async health(f) {
    return healthOf(await servedProductionCommit(f.projectId));
  },
  async smoke(f) {
    const served = await servedProductionCommit(f.projectId);
    if (!served.ok || !f.commit)
      return { state: 'unread', detail: 'no served commit to compare with the release' };
    if (served.value.toLowerCase().startsWith(f.commit.toLowerCase().slice(0, 7)))
      return { state: 'ok' };
    const carries = await servedCarries(f.projectId, f.commit, served.value).catch(
      (err: unknown) => ({
        ok: false as const,
        why: err instanceof Error ? err.message : String(err),
      }),
    );
    return smokeOf(f.commit, served.value, carries);
  },
  async errors(f) {
    try {
      const listing = await readProjectSentryIssues({
        projectId: f.projectId,
        window: '1h',
        limit: 25,
      });
      const fresh = listing.issues.filter(
        (i) => i.firstSeen && new Date(i.firstSeen) >= f.releasedAt,
      );
      return fresh.length === 0
        ? { state: 'ok' }
        : {
            state: 'broke',
            detail: `${fresh.length} error(s) first seen since the deploy: ${fresh
              .slice(0, 3)
              .map((i) => i.shortId ?? i.id)
              .join(', ')}`,
          };
    } catch (err) {
      return {
        state: 'unread',
        detail: `Sentry could not be read: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};

export interface PostDeployResult {
  weighed: number;
  broke: number;
}

/** Weigh every release whose ten minutes have passed and that was not weighed yet. */
export async function weighPostDeployWindows(
  now: Date = new Date(),
  readers: PostDeployReaders = defaultPostDeployReaders,
  recordReds: (projectId: string, commit: string) => Promise<number> = recordUnrelatedReds,
): Promise<PostDeployResult> {
  const out: PostDeployResult = { weighed: 0, broke: 0 };
  const due = await db
    .select({
      runId: pipelineRuns.id,
      projectId: pipelineRuns.projectId,
      version: pipelineRuns.releaseVersion,
      releasedAt: pipelineRuns.releaseReleasedAt,
      commit: sql<string | null>`lower(btrim(${pipelineRuns.metadata} -> 'finish' ->> 'commit'))`,
    })
    .from(pipelineRuns)
    .where(
      and(
        isNotNull(pipelineRuns.releaseVersion),
        isNotNull(pipelineRuns.releaseReleasedAt),
        lte(pipelineRuns.releaseReleasedAt, new Date(now.getTime() - POST_DEPLOY_WINDOW_MS)),
        gt(pipelineRuns.releaseReleasedAt, new Date(now.getTime() - WEIGH_WITHIN_MS)),
        sql`(${pipelineRuns.metadata} -> 'postDeploy') IS NULL`,
        sql`(${pipelineRuns.metadata} ->> 'source') = 'release-batch'`,
      ),
    );
  for (const r of due) {
    if (!r.version || !r.releasedAt) continue;
    try {
      const facts: PostDeployFacts = {
        runId: r.runId,
        projectId: r.projectId,
        version: r.version,
        commit: r.commit,
        releasedAt: r.releasedAt,
      };
      const [health, smoke, errors] = await Promise.all([
        readers.health(facts),
        readers.smoke(facts),
        readers.errors(facts),
      ]);
      const weighed = weighPostDeploy({ health, smoke, errors });
      await writeRunMetadata(r.runId, {
        merge: {
          postDeploy: {
            at: now.toISOString(),
            clear: weighed.clear,
            broke: weighed.broke,
            unread: weighed.unread,
          },
        },
        touch: false,
      });
      out.weighed += 1;
      // a red check unrelated to these answers holds nothing: it is debt (REQ-122 BC-15)
      if (r.commit)
        await recordReds(r.projectId, r.commit).catch((err: unknown) =>
          logger.warn({ err, runId: r.runId }, 'post-deploy window: unrelated reds not read'),
        );
      if (weighed.broke.length > 0) {
        out.broke += 1;
        await openDeployBreakHotfix({
          projectId: r.projectId,
          runId: r.runId,
          what: `release ${r.version}`,
          why: weighed.broke.join('; '),
        });
      }
    } catch (err) {
      logger.error(
        { err, runId: r.runId },
        'post-deploy window: could not be weighed, tried again next pass',
      );
    }
  }
  return out;
}
