/**
 * ISS-1988: memory search is the find door's memory filter, and it answers memory's own hits. Where a
 * copy of an issue is kept under a sourceRef that is no issue id ("merge commit", "no commit" and
 * "merge request" each reached one on forge-dev and answered 500), and where a comment records a
 * decision the query's words hold ("refuse" answered hits with a score and nothing else), each
 * answers 200 with hits that carry an id and text.
 *
 * @direct-test-of packages/core/src/find/memory-filter.ts
 * @direct-test-of packages/core/src/find/service.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  createTestIssue,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';
import { modelLikeVector } from '../helpers/word-vector.js';

vi.mock('../../src/integrations/llm/index.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  embed: async (_s: unknown, text: string) => modelLikeVector(text),
  embedQuery: async (_s: unknown, text: string) => modelLikeVector(text),
  embedBatch: async (_s: unknown, texts: string[]) => texts.map(modelLikeVector),
}));

const w = { projectId: '', token: '', issueId: '' };

async function note(ref: string, text: string, source = 'note') {
  await db.execute(sql`
    INSERT INTO memories (project_id, source, source_ref, text_content, embedding)
    VALUES (${w.projectId}, ${source}, ${ref}, ${text}, ${`[${modelLikeVector(text).join(',')}]`}::vector)`);
}

beforeAll(async () => {
  const owner = await createTestUser({ verified: true });
  const project = await createTestProject(owner.id);
  await addProjectMember(project.id, owner.id, 'owner');
  w.projectId = project.id;
  w.token = await userToken(owner.id);
  const issue = await createTestIssue(w.projectId, owner.id, 3001, {
    status: 'open',
    createdAt: new Date(),
  });
  w.issueId = issue.id;
  await db.execute(
    sql`UPDATE issues SET title = 'A merge commit lands twice' WHERE id = ${issue.id}`,
  );
  // a legacy copy kept under a key, not an issue id: it names no issue and must not fail the search
  await note(
    'ISS-12',
    'We never git commit to main: merge commit, merge request, no commit.',
    'issue',
  );
  await note('n1', 'A merge commit is never rebased; the merge request is refused when behind.');
  await note('n2', 'There is no commit to mark until the merge lands.');
  await note(issue.id, 'A merge commit lands twice', 'issue');
  await db.execute(sql`
    INSERT INTO comments (id, issue_id, author_id, body, intent, decision)
    VALUES (${randomUUID()}, ${issue.id}, ${owner.id}, 'We refuse a merge request that is behind its base.', 'decision',
            ${JSON.stringify({ decision: 'refuse a merge request behind base', reason: 'no commit lands' })}::jsonb)`);
});

describe('memory search is the memory filter of the find door', () => {
  for (const query of ['merge commit', 'no commit', 'merge request', 'refuse']) {
    it(`answers "${query}" with memory's own hits, each carrying its id and text`, async () => {
      const res = await api(w.token, 'POST', '/api/memory/search', {
        projectId: w.projectId,
        query,
        topK: 10,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const hits = res.body.hits as { id?: string; text?: string }[];
      expect(hits.length).toBeGreaterThan(0);
      for (const h of hits) {
        expect(h.id, JSON.stringify(h)).toBeTypeOf('string');
        expect(h.text, JSON.stringify(h)).toBeTypeOf('string');
      }
    });
  }
});

describe('the issue list text filter reads the same memory arm', () => {
  it('lists for "merge commit" with the legacy copy in the index', async () => {
    const res = await api(
      w.token,
      'GET',
      `/api/projects/${w.projectId}/issues/search?q=${encodeURIComponent('merge commit')}&limit=10`,
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body.items as { id: string }[]).map((i) => i.id)).toContain(w.issueId);
  });
});
