/**
 * ISS-2276 c16-c20 (ISS-2224): a release recorded shipped on both production sites, of which one never
 * went live. Whoever settles releases records that site missing with why and on what evidence: the
 * release reads partly shipped, names the site and who it waits on, the issues that site alone
 * delivered stop reading live and the original record stays beside the correction; evidence that the
 * site is live restores it. A wrong correction is refused by its cause and changes nothing.
 *
 * @direct-test-of packages/core/src/release-batch/site-corrections.ts
 * @direct-test-of packages/core/src/release-batch/site-correction-routes.ts
 * @direct-test-of packages/core/src/pipeline/site-corrections-read.ts
 * @direct-test-of packages/core/src/pipeline/live-reach.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { withKernelMarker } from '../../src/db/kernel-marker.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  rows,
  truncateAll,
} from '../helpers/factories.js';
import {
  fakeCoolify,
  registerAllIntegrations,
  releaseWorld,
  seedDeployBinding,
  seedProjectDocument,
} from '../helpers/release-world.js';

const COMMIT = 'de7ccf81'.padEnd(40, '0');

vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
  resolveSourceHost: async () => ({
    provider: 'github',
    fullName: 'acme/sidcorp-mail',
    branchHead: async () => COMMIT,
  }),
}));

let projectId = '';
let ownerId = '';
let token = '';
let mail = '';
let webmail = '';
const fx = releaseWorld(() => ({ projectId, ownerId }));
fakeCoolify();

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  registerAllIntegrations();
  await startQueue();
  const { boss } = await import('../../src/queue/boss.js');
  const { INTEGRATIONS_QUEUE_NAME } = await import('../../src/queue/names.js');
  await boss.createQueue(INTEGRATIONS_QUEUE_NAME);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  token = await userToken(ownerId);
  const coolify = (app: string) => ({
    baseUrl: 'http://coolify.invalid',
    targets: [{ id: `t-${app}`, label: app, resourceUuid: `${app}-uuid` }],
  });
  mail = await seedDeployBinding(projectId, ownerId, coolify('mail'));
  webmail = await seedDeployBinding(projectId, ownerId, coolify('webmail'));
  // production is two sites: its own deployment (mail.sidcorp.co) and `webmail`, each on request
  await seedProjectDocument(projectId, ownerId, {
    defaultBranch: 'main',
    promotions: [{ from: 'main', to: 'production', via: 'merge' }],
    environments: {
      live: {
        tier: 'production',
        deploysFrom: 'production',
        deployment: { binding: mail, trigger: 'on-request' },
        url: 'https://mail.example.test',
        sites: [
          {
            name: 'webmail',
            deployment: { binding: webmail, trigger: 'on-request' },
            url: 'https://webmail.example.test',
          },
        ],
      },
    },
  });
  await fx.seedReleaseRunner();
});

type Doc = Record<string, unknown>;
type Site = { name: string; state: string; serves: string | null; url: string | null };

const send = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  api(token, method, `/api/projects/${projectId}${path}`, body);

const call = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
  const res = await send(method, path, body);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body as Doc;
};

/** An issue at the gate whose one live criterion passed at its commit, so a release closes it (ISS-1583). */
const judged = () => fx.judgedRow(COMMIT, new Date(Date.now() - 60_000).toISOString());

async function cut(): Promise<{ runId: string; version: string; issueId: string }> {
  const issueId = await judged();
  const { runId, version } = await fx.claim([issueId]);
  await withKernelMarker(db, (tx) =>
    tx.execute(
      sql`UPDATE jobs SET status = 'done', finished_at = now() WHERE pipeline_run_id = ${runId}`,
    ),
  );
  return { runId, version: String(version), issueId };
}

const deploy = (runId: string) =>
  call('POST', '/integrations/coolify/deploy', { pipelineRunId: runId });
const confirm = (bindingId: string) =>
  call('POST', `/integrations/${bindingId}/confirm-prod-deploy`, {});

async function release(version: string): Promise<Doc & { state: string; sites: Site[] }> {
  return (await call('GET', `/releases/${version}`)).release as Doc & {
    state: string;
    sites: Site[];
  };
}
const statesOf = (sites: Site[]) => sites.map((s) => [s.name, s.state]);

async function shipped(): Promise<{ version: string; issueId: string }> {
  const { runId, version, issueId } = await cut();
  await deploy(runId);
  await confirm(mail);
  await confirm(webmail);
  await call('POST', `/release-batches/${runId}/finish`, {
    sites: [
      { name: 'live', serves: version },
      { name: 'webmail', serves: COMMIT },
    ],
  });
  const { finishReleaseBatch } = await import('../../src/release-batch/finish.js');
  await finishReleaseBatch(runId, { type: 'user', id: ownerId, agency: 'agent' });
  return { version, issueId };
}

const codeOf = (body: unknown) => JSON.stringify(body).match(/"code":"([A-Z_]+)"/)?.[1];

describe('a shipped release one site of which never went live (ISS-2276 c16-c20)', () => {
  it('reads partly shipped naming the site and who it waits on, keeps the record, and is restored by evidence', async () => {
    const { version, issueId } = await shipped();
    const correct = (body: unknown) => send('POST', `/releases/${version}/site-corrections`, body);

    const gone = await correct({
      site: 'webmail',
      live: false,
      reason: 'the webmail deploy never started; mail is live',
      evidence: 'curl https://webmail.example.test/version answers 0.15.0',
      waitsOn: 'Tuyen',
      issueIds: [issueId],
    });
    expect(gone.status, JSON.stringify(gone.body)).toBe(201);
    const partly = await release(version);
    expect(partly.state).toBe('shipped');
    expect(statesOf(partly.sites)).toEqual([
      ['live', 'shipped'],
      ['webmail', 'not_reached'],
    ]);
    const webmailSite = partly.sites.find((s) => s.name === 'webmail') as Site & {
      missing: { reason: string; by: string };
    };
    expect(webmailSite.serves, 'the original record stays readable').toBe(COMMIT);
    expect(webmailSite.missing).toMatchObject({ by: ownerId, waitsOn: 'Tuyen' });
    const corrections = partly.siteCorrections as Array<{
      reason: string;
      evidence: string;
      at: string;
    }>;
    expect(corrections).toHaveLength(1);
    expect(corrections[0]?.evidence).toContain('0.15.0');
    const waiting = JSON.stringify(partly.waitingOn);
    expect(waiting).toContain('partly shipped');
    expect(waiting).toContain('webmail');
    expect(waiting).toContain('Tuyen');
    expect(partly.attentionGroup).toBe('waiting');

    const { liveReachOfIssues } = await import('../../src/pipeline/live-reach.js');
    const [row] = await rows<{ merged_at: Date; merged_commit_sha: string | null }>(
      sql`SELECT merged_at, merged_commit_sha FROM issues WHERE id = ${issueId}`,
    );
    const reach = async () =>
      (
        await liveReachOfIssues(
          projectId,
          [
            {
              id: issueId,
              status: 'closed',
              mergedAt: row?.merged_at ?? null,
              mergedCommitSha: row?.merged_commit_sha ?? null,
            },
          ],
          'production',
        )
      ).get(issueId)?.state;
    expect(await reach(), 'the issue webmail alone delivered is not live').toBe('not_on_live');

    const back = await correct({
      site: 'webmail',
      live: true,
      evidence: 'curl https://webmail.example.test/version answers the release',
    });
    expect(back.status, JSON.stringify(back.body)).toBe(201);
    const whole = await release(version);
    expect(statesOf(whole.sites)).toEqual([
      ['live', 'shipped'],
      ['webmail', 'shipped'],
    ]);
    expect(whole.attentionGroup).toBe('done');
    expect(whole.siteCorrections as unknown[]).toHaveLength(2);
    expect(await reach()).toBe('on_live');
  });

  it('refuses a correction by its cause and changes nothing', async () => {
    const { version } = await shipped();
    const correct = (body: unknown) => send('POST', `/releases/${version}/site-corrections`, body);
    const base = { site: 'webmail', live: false, reason: 'down', evidence: 'curl answers 502' };

    const undeclared = await correct({ ...base, site: 'bot' });
    expect(codeOf(undeclared.body)).toBe('RELEASE_SITE_UNDECLARED');
    expect(JSON.stringify(undeclared.body)).toContain('environments.<production>.sites');
    expect(codeOf((await correct({ ...base, reason: undefined })).body)).toBe(
      'RELEASE_SITE_CORRECTION_REASON',
    );
    expect(codeOf((await correct({ ...base, evidence: ' ' })).body)).toBe(
      'RELEASE_SITE_CORRECTION_EVIDENCE',
    );
    expect(codeOf((await correct({ ...base, live: true })).body)).toBe('RELEASE_SITE_NOT_MISSING');
    const notShipped = await send('POST', '/releases/9.9.9/site-corrections', base);
    expect(codeOf(notShipped.body)).toBe('RELEASE_SITE_CORRECTION_NOT_SHIPPED');
    expect((await release(version)).siteCorrections).toEqual([]);
  });
});
