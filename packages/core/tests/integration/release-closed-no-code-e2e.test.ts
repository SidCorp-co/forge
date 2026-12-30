// ISS-2276 c54, c34, c10, c48 on Proxy ISS-33's shape: a review closed on a note alone waits for no release.
// ISS-2279 c50: an issue at the gate on a text-only landing is held naming the record that clears it.
// @direct-test-of packages/core/src/issues/waiting-for-release.ts
// @direct-test-of packages/core/src/release-batch/shipped-in.ts
// @direct-test-of packages/core/src/release-batch/approval-ask.ts
// @direct-test-of packages/core/src/release-batch/landed-build.ts

import { ISSUE_MACHINE } from '@forge/contracts/issue-machine';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { agentOwedHolds } from '../../src/release-batch/agent-owed-holds.js';
import { draftReleaseIssueIds } from '../../src/release-batch/index.js';
import { landedBuildsOf } from '../../src/release-batch/landed-build.js';
import { sweepAutomaticReleases } from '../../src/release-batch/release-sweep.js';
import { recordShippedIn } from '../../src/release-batch/shipped-in.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  createTestProject,
  createTestUser,
  seedIssueStatus,
  truncateAll,
} from '../helpers/factories.js';
import { registerAllIntegrations, releaseWorld } from '../helpers/release-world.js';

vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
  resolveSourceHost: async () => ({
    provider: 'github',
    fullName: 'acme/proxy',
    branchHead: async () => 'a'.repeat(40),
    compareFiles: async () => ({ status: 'ahead', files: [] }),
  }),
}));

const APP = { id: 't-app', label: 'App', resourceUuid: 'app-uuid' };
const CHANGED = { section: 'Changed', title: 'Review', userFacing: 'The review is written.' };

let projectId = '';
let ownerId = '';
const fx = releaseWorld(() => ({ projectId, ownerId }));

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  registerAllIntegrations();
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await fx.declareProduction({ baseUrl: 'http://coolify.invalid', targets: [APP] }, 'none');
  await db.execute(sql`
    UPDATE project_config_documents
       SET document = jsonb_set(document, '{release,approval,required}', 'true'::jsonb)
     WHERE project_id = ${projectId}`);
  await fx.seedReleaseRunner();
});

async function reviewClosedOnANote(note: unknown): Promise<string> {
  const id = await fx.insertIssue('awaiting_release', note);
  await db.execute(sql`UPDATE issues SET merged_at = now() - interval '3 hours' WHERE id = ${id}`);
  await seedIssueStatus(id, 'closed');
  await db.execute(sql`
    INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, machine_version,
                                    actor_type, actor_agency, actor_id, source)
    VALUES ('issue', ${id}, 'awaiting_release', 'closed', ${ISSUE_MACHINE.shapes.length},
            'user', 'agent', ${ownerId}, 'test')`);
  return id;
}

const owed = async () => (await agentOwedHolds(projectId)).map((h) => h.issueId);

describe('a closed issue whose mark names nothing waits for no release once it says it changed no code', () => {
  it('with a Skip note: on no draft, held by no sweep, owed by nobody', async () => {
    const id = await reviewClosedOnANote(undefined);

    expect(await draftReleaseIssueIds(projectId)).not.toContain(id);
    await sweepAutomaticReleases();
    expect(await fx.holdOf(id)).toBeNull();
    await sweepAutomaticReleases();
    expect(await fx.holdOf(id)).toBeNull();
    expect(await owed()).not.toContain(id);
  });

  it('with a note that is not Skip: the hold names `version: null`, which clears it for good', async () => {
    const id = await reviewClosedOnANote(CHANGED);
    expect(await draftReleaseIssueIds(projectId)).toContain(id);
    await sweepAutomaticReleases();
    const held = await fx.holdOf(id);
    expect(held?.code).toBe('RELEASE_APPROVAL_UNASKABLE');
    expect(held?.reason).toContain('`version: null`');
    const build = (await landedBuildsOf([id])).get(id);
    expect(build && 'why' in build ? build.why : '').toContain('`version: null`');

    await recordShippedIn({
      projectId,
      issueId: id,
      version: null,
      evidence: 'A review: its deliverable is the comment, no file changed.',
      userId: ownerId,
    });

    expect(await draftReleaseIssueIds(projectId)).not.toContain(id);
    await sweepAutomaticReleases();
    expect(await fx.holdOf(id)).toBeNull();
    await sweepAutomaticReleases();
    expect(await fx.holdOf(id)).toBeNull();
    expect(await owed()).not.toContain(id);
  });

  it('a record of no release made before its newest close does not take a reworked close off', async () => {
    const id = await reviewClosedOnANote(CHANGED);
    await recordShippedIn({
      projectId,
      issueId: id,
      version: null,
      evidence: 'no file',
      userId: ownerId,
    });
    expect(await draftReleaseIssueIds(projectId)).not.toContain(id);
    await db.execute(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, machine_version,
                                      actor_type, actor_agency, actor_id, source, created_at)
      VALUES ('issue', ${id}, 'awaiting_release', 'closed', ${ISSUE_MACHINE.shapes.length},
              'user', 'agent', ${ownerId}, 'test', now() + interval '1 minute')`);

    expect(await draftReleaseIssueIds(projectId)).toContain(id);
  });

  it('a mark that names a commit keeps it on the draft, Skip or not', async () => {
    const id = await reviewClosedOnANote(undefined);
    await db.execute(sql`UPDATE issues SET merged_commit_sha = ${'b'.repeat(40)} WHERE id = ${id}`);

    expect(await draftReleaseIssueIds(projectId)).toContain(id);
  });
});

describe('a landed issue whose landing names no commit, on a project whose releases need approval', () => {
  it('is held naming the no-release record and its call, which is accepted and clears the hold', async () => {
    const id = await fx.insertIssue('awaiting_release', CHANGED, true, ['The note is written']);
    await db.execute(
      sql`UPDATE issues SET merged_at = now() - interval '3 hours' WHERE id = ${id}`,
    );

    await sweepAutomaticReleases();
    const held = await fx.holdOf(id);
    expect(held?.code).toBe('RELEASE_APPROVAL_UNASKABLE');
    expect(held?.reason).toContain(`POST /api/projects/${projectId}/shipped-in-records`);
    expect(held?.reason).toContain('`version: null`');
    expect(held?.reason).not.toContain('Correct that, or cut the release');

    await recordShippedIn({
      projectId,
      issueId: id,
      version: null,
      evidence: 'git diff --stat at its landing: no file changed, the deliverable is the note.',
      userId: ownerId,
    });

    expect(await fx.holdOf(id)).toBeNull();
  });
});
