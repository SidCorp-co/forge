/**
 * REQ-66 BC-1, BC-3, BC-7 (ISS-694) and REQ-137 BC-7 (ISS-1994): anyone reports from any page, as
 * themselves, with one sentence and a screenshot; the item is stored and answered first, a word-for-word
 * repeat joins the open item as an occurrence, and the agent fills the kind and severity after the
 * answer, no model call or vector search on the request path; on a sensitive project the agent reads the
 * sentence scrubbed, the screenshot only once its reporter marks it redacted, and at no_egress neither.
 *
 * The model is a stand-in that answers what each test sets, behind the real egress gate, and keeps
 * the prompt it was sent; the embedder is a word bag, so the nearest item shares the sentence's words.
 *
 * @direct-test-of packages/core/src/feedback/report.ts
 * @direct-test-of packages/core/src/feedback/occurrences.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  closeWorld,
  type Doc,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';

const DIM = 1536;

function wordBag(text: string): number[] {
  const v = new Array<number>(DIM).fill(0);
  for (const w of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    let h = 7;
    for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) % DIM;
    v[h] = (v[h] ?? 0) + 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

vi.mock('../../src/integrations/llm/embeddings.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  embeddingsConfigured: () => true,
  embedWithModel: async (_scope: unknown, text: string) => {
    await new Promise((r) => setTimeout(r, model.delayMs));
    return {
      vector: wordBag(text),
      model: 'word-bag',
    };
  },
}));

const model = vi.hoisted(() => ({
  answer: { kind: 'bug', severity: 'high', sameAs: null as string | null },
  sent: [] as string[],
  /** Set: the stand-in misses as the live model did at dev.319 (ISS-694). */
  miss: null as string | null,
  /** Set: the embedder and the model take this long, as a slow provider does. */
  delayMs: 0,
}));

vi.mock('../../src/integrations/llm/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/integrations/llm/index.js')>();
  const { egressScoped } = await import('../../src/lib/data-egress.js');
  return {
    ...real,
    callFastModelObject: async (scope: { surface: string }, prompt: string, ...rest: unknown[]) => {
      if (scope.surface !== 'feedback') {
        return (real.callFastModelObject as (...a: unknown[]) => unknown)(scope, prompt, ...rest);
      }
      const sent = await egressScoped(scope as never, prompt);
      if (!sent.ok) return { ok: false, miss: 'withheld', detail: sent.refusal.code };
      await new Promise((r) => setTimeout(r, model.delayMs));
      model.sent.push(sent.text);
      if (model.miss) return { ok: false, miss: model.miss };
      return { ok: true, value: { ...model.answer }, modelId: 'test-fast' };
    },
  };
});

/** A 1x1 PNG, the smallest screenshot the attachment sniffer stores as an image. */
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const shot = (redacted: boolean) => ({
  name: 'screenshot.png',
  mime: 'image/png',
  contentBase64: PNG,
  redacted,
});

let say: (who: string, method: string, path: string, body?: unknown) => Promise<Reply>;
const p = { open: '', redact: '', closed: '' };
let ownerId = '';

async function project(level: 'off' | 'redact' | 'no_egress'): Promise<string> {
  const id = (await createTestProject(ownerId)).id;
  if (level !== 'off') {
    const { seedProjectDocument } = await import('../helpers/release-world.js');
    await seedProjectDocument(id, ownerId, { environments: {}, extra: { sensitiveData: level } });
  }
  return id;
}

const report = (who: string, projectId: string, body: Record<string, unknown>) =>
  say(who, 'POST', `/api/projects/${projectId}/feedback/report`, body);

/** The item's vector is written after its filing commits: read until it is. */
async function embedded(projectId: string, key: string): Promise<void> {
  for (let i = 0; i < 50; i += 1) {
    const [row] = await rows<{ status: string }>(
      sql`SELECT e.status FROM item_embeddings e JOIN feedback f ON f.id = e.feedback_id
        WHERE f.project_id = ${projectId} AND f.fb_seq = ${Number(key.slice(3))}`,
    );
    if (row?.status === 'embedded') return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${key} was never embedded`);
}

/** The agent's reading is written after the answer: read the item until `done` holds of it. */
async function itemWhen(
  projectId: string,
  key: string,
  done: (item: Doc) => boolean,
): Promise<Doc> {
  let item: Doc = {};
  for (let i = 0; i < 80; i += 1) {
    item = ok(await say('owner', 'GET', `/api/projects/${projectId}/feedback/${key}`))
      .feedback as Doc;
    if (done(item)) return item;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(
    `${key} never read: ${JSON.stringify({ kind: item.kind, severity: item.severity })}`,
  );
}

const itemCount = async (projectId: string) =>
  (
    await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM feedback WHERE project_id = ${projectId}`,
    )
  )[0]?.n;

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const { mintPat } = await import('../../src/credentials/pat.js');
  const { PAT_GRANT_EPOCH } = await import('../../src/credentials/pat-permissions.js');
  ownerId = (await createTestUser({ verified: true })).id;
  const viewer = (await createTestUser({ verified: true })).id;
  const other = (await createTestUser({ verified: true })).id;
  const agent = (await createTestUser({ kind: 'agent' })).id;
  p.open = await project('off');
  p.redact = await project('redact');
  p.closed = await project('no_egress');
  for (const id of [p.open, p.redact, p.closed]) {
    await addProjectMember(id, viewer, 'viewer');
    await addProjectMember(id, other, 'member');
    await addProjectMember(id, agent, 'member');
  }
  const agentPat = (
    await mintPat({
      permissions: ['*'],
      userId: agent,
      name: 'box',
      projectIds: [p.open, p.redact, p.closed],
      grantEpoch: PAT_GRANT_EPOCH,
    })
  ).plaintext;
  say = requester(app, {
    owner: await signUserToken(ownerId),
    viewer: await signUserToken(viewer),
    other: await signUserToken(other),
    agent: agentPat,
  });
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe('anyone files from any page as themselves, with one sentence and a screenshot (BC-1)', () => {
  it('files a viewer’s sentence at once, then the agent writes the kind and severity it read, about the page, with its screenshot', async () => {
    model.answer = { kind: 'bug', severity: 'high', sameAs: null };
    const filed = ok(
      await report('viewer', p.open, {
        said: 'The board scrolls to the top by itself every few seconds',
        whereSeen: '/projects/demo/board',
        screenshot: shot(false),
      }),
      201,
    );
    expect(filed).toMatchObject({
      created: true,
      filledBy: 'agent',
      screenshot: { state: 'kept' },
    });
    expect(filed.feedback, 'answered stored, before the reading').toMatchObject({
      kind: 'idea',
      severity: 'medium',
    });
    const item = await itemWhen(
      p.open,
      String((filed.feedback as Doc).key),
      (i) => i.kind === 'bug',
    );
    expect(item).toMatchObject({
      title: 'The board scrolls to the top by itself every few seconds',
      kind: 'bug',
      severity: 'high',
      target: { type: 'screen', key: '/projects/demo/board' },
      reporter: { name: expect.any(String), agency: 'human' },
    });
    expect(item.attachments).toEqual([
      expect.objectContaining({ mime: 'image/png', redacted: false }),
    ]);
    expect(model.sent.at(-1)).toContain('Page: /projects/demo/board');
  });

  // REQ-137 BC-7: plant a slow embedder and a slow model, and watch the answer not wait on them
  it('answers within a second while the embedding and the reading take three, then the reading lands', async () => {
    model.answer = { kind: 'change_request', severity: 'low', sameAs: null };
    model.delayMs = 3000;
    try {
      const started = Date.now();
      const filed = ok(
        await report('viewer', p.open, {
          said: 'Let the roster print on one page',
          whereSeen: '/projects/demo/roster',
        }),
        201,
      );
      expect(Date.now() - started, 'the answer waited on a provider').toBeLessThan(1000);
      const key = String((filed.feedback as Doc).key);
      expect(filed.feedback).toMatchObject({ kind: 'idea', severity: 'medium' });
      await itemWhen(p.open, key, (i) => i.kind === 'change_request' && i.severity === 'low');
      await embedded(p.open, key);
    } finally {
      model.delayMs = 0;
    }
  });

  it('is about the issue the page shows, where its path names one', async () => {
    model.answer = { kind: 'question', severity: 'low', sameAs: null };
    const made = ok(
      await say('owner', 'POST', `/api/projects/${p.open}/issues`, { title: 'Export the board' }),
      201,
    );
    const key = String(made.displayId);
    const filed = ok(
      await report('viewer', p.open, {
        said: 'Which columns does the export keep',
        whereSeen: `/projects/demo/issues/${key}`,
      }),
      201,
    );
    expect(filed.feedback).toMatchObject({ target: { type: 'issue', key } });
    await itemWhen(p.open, String((filed.feedback as Doc).key), (i) => i.kind === 'question');
    expect(filed.screenshot).toEqual({ state: 'none' });
  });

  it('refuses a sentence that is empty, naming the field', async () => {
    const res = await report('viewer', p.open, { said: '   ', whereSeen: '/projects/demo/board' });
    expect(res.status, JSON.stringify(res.json)).toBe(400);
    expect(JSON.stringify(res.json)).toMatch(/said/);
  });
});

describe('a repeat joins the open item as an occurrence, never a new item (BC-3)', () => {
  // ISS-694, dev.319: the reading missed on every call, and an identical sentence 50 s later was a new item
  it('joins a word-for-word repeat to its open item where the agent cannot read it, and at no_egress', async () => {
    model.miss = 'failed';
    try {
      const said = 'The issues list shows an empty Status column for every row';
      const first = ok(
        await report('viewer', p.open, { said, whereSeen: '/projects/demo/issues', kind: 'bug' }),
        201,
      );
      const key = String((first.feedback as Doc).key);
      const before = await itemCount(p.open);
      const again = ok(
        await report('other', p.open, {
          said: `  ${said.toUpperCase()} `,
          whereSeen: '/projects/demo/issues',
          screenshot: shot(false),
        }),
        200,
      );
      expect(again).toMatchObject({ created: false, feedback: { key } });
      expect(await itemCount(p.open), 'no new item').toBe(before);
      const item = ok(await say('owner', 'GET', `/api/projects/${p.open}/feedback/${key}`))
        .feedback as Doc;
      expect(item.occurrences as Doc[]).toHaveLength(1);
      // undetermined and the nearest open item is a different problem: a new item, never a guess
      const other = ok(
        await report('other', p.open, {
          said: 'The issues list shows a wrong Status column for one row',
          whereSeen: '/projects/demo/issues',
          kind: 'bug',
        }),
        201,
      );
      expect(other.created).toBe(true);
      expect((other.feedback as Doc).key).not.toBe(key);
      expect(await itemCount(p.open), 'the different sentence is its own item').toBe(
        (before ?? 0) + 1,
      );
    } finally {
      model.miss = null;
    }
    const said = 'The shift planner forgets the chosen week';
    const filed = ok(
      await report('viewer', p.closed, { said, whereSeen: '/projects/demo/plan', kind: 'bug' }),
      201,
    );
    const repeat = ok(
      await report('other', p.closed, { said, whereSeen: '/projects/demo/plan' }),
      200,
    );
    expect(repeat).toMatchObject({
      created: false,
      feedback: { key: (filed.feedback as Doc).key },
    });
  });

  it('carries the repeats a duplicate had joined to the root a triage later merged it into', async () => {
    model.answer = { kind: 'bug', severity: 'high', sameAs: null };
    const later = ok(
      await report('owner', p.open, {
        said: 'Exporting the roster loses the night shift',
        whereSeen: '/projects/demo/roster',
      }),
      201,
    ).feedback as Doc;
    await embedded(p.open, String(later.key));
    const joined = ok(
      await report('other', p.open, {
        said: 'Exporting the roster loses the night shift',
        whereSeen: '/projects/demo/roster',
      }),
      200,
    ).feedback as Doc;
    const repeater = String((joined.occurrences as Doc[])[0]?.reporter.id);
    model.answer = { kind: 'bug', severity: 'high', sameAs: null };
    const root = ok(
      await report('viewer', p.open, {
        said: 'Night shift rows vanish from every export',
        whereSeen: '/projects/demo/exports',
      }),
      201,
    ).feedback as Doc;
    await rows(sql`
      UPDATE feedback SET duplicate_of = (SELECT id FROM feedback WHERE project_id = ${p.open} AND fb_seq = ${Number(String(root.key).slice(3))})
      WHERE project_id = ${p.open} AND fb_seq = ${Number(String(later.key).slice(3))}
    `);
    const read = ok(await say('owner', 'GET', `/api/projects/${p.open}/feedback/${root.key}`))
      .feedback as Doc;
    expect(
      (read.reporters as Doc[]).find((r) => r.id === repeater),
      'the repeat that joined the duplicate is told of the root, by the duplicate it joined',
    ).toMatchObject({ from: later.key });
  });
});

describe('personal data is removed before a model reads feedback on a sensitive project (BC-7)', () => {
  it('sends the agent the sentence scrubbed where the project redacts', async () => {
    model.answer = { kind: 'bug', severity: 'medium', sameAs: null };
    ok(
      await report('viewer', p.redact, {
        said: 'Mail to ann.lee@example.com bounces from the invite page',
        whereSeen: '/projects/demo/invite',
      }),
      201,
    );
    for (let i = 0; i < 50 && !model.sent.some((t) => t.includes('invite page')); i += 1) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const sent = model.sent.filter((t) => t.includes('invite page'));
    expect(sent, 'the agent read the sentence after the answer').toHaveLength(1);
    expect(sent[0]).not.toContain('ann.lee@example.com');
  });

  it('keeps an attachment filed through the item’s own door from an agent where the project redacts, until it is marked redacted', async () => {
    const made = ok(
      await say('owner', 'POST', `/api/projects/${p.redact}/feedback`, {
        kind: 'bug',
        title: 'The ward board is blank',
        screen: '/projects/demo/wards',
      }),
      201,
    ).feedback as Doc;
    const { redacted: _r, ...unmarked } = shot(false);
    const attached = ok(
      await say(
        'owner',
        'POST',
        `/api/projects/${p.redact}/feedback/${String(made.key)}/attachments`,
        unmarked,
      ),
      201,
    ).feedback as Doc;
    const [a] = attached.attachments as Doc[];
    const res = await say(
      'agent',
      'GET',
      `/api/projects/${p.redact}/feedback/${String(made.key)}/attachments/${String(a?.id)}`,
    );
    expect(res.status, 'no scrubber read the image, so no model may').toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.json)).toContain('EGRESS_BYTES_UNREDACTED');
  });

  it('hands an agent a screenshot’s bytes only once its reporter marked it redacted, and a person always', async () => {
    model.answer = { kind: 'bug', severity: 'medium', sameAs: null };
    const filed = ok(
      await report('viewer', p.redact, {
        said: 'The patient list shows the wrong ward',
        whereSeen: '/projects/demo/wards',
        screenshot: shot(false),
      }),
      201,
    ).feedback as Doc;
    const bytesOf = (who: string, aid: string) =>
      say(who, 'GET', `/api/projects/${p.redact}/feedback/${String(filed.key)}/attachments/${aid}`);
    const [unredacted] = filed.attachments as Doc[];
    const refused = await bytesOf('agent', String(unredacted?.id));
    expect(refused.status, JSON.stringify(refused.json)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(refused.json)).toContain('EGRESS_BYTES_UNREDACTED');
    expect((await bytesOf('owner', String(unredacted?.id))).status, 'a person reads it whole').toBe(
      200,
    );

    const marked = ok(
      await say(
        'owner',
        'POST',
        `/api/projects/${p.redact}/feedback/${String(filed.key)}/attachments`,
        {
          ...shot(true),
        },
      ),
      201,
    ).feedback as Doc;
    const redacted = (marked.attachments as Doc[]).find((a) => a.redacted === true);
    expect((await bytesOf('agent', String(redacted?.id))).status).toBe(200);
  });

  it('files provisionally where the project keeps feedback from models, nothing reaching the model, and keeps the screenshot from every agent', async () => {
    const sent = model.sent.length;
    const asked = ok(
      await report('viewer', p.closed, {
        said: 'The ward list will not load at all',
        whereSeen: '/projects/demo/wards',
      }),
      201,
    );
    expect(asked.feedback).toMatchObject({ kind: 'idea', severity: 'medium' });
    await new Promise((r) => setTimeout(r, 500));
    expect(model.sent.length, 'nothing reached the model').toBe(sent);

    const filed = ok(
      await report('viewer', p.closed, {
        said: 'The ward list will not load',
        whereSeen: '/projects/demo/wards',
        kind: 'bug',
        screenshot: shot(true),
      }),
      201,
    );
    expect(filed).toMatchObject({
      filledBy: 'reporter',
      feedback: { kind: 'bug', severity: 'medium' },
    });
    const [a] = (filed.feedback as Doc).attachments as Doc[];
    const res = await say(
      'agent',
      'GET',
      `/api/projects/${p.closed}/feedback/${String((filed.feedback as Doc).key)}/attachments/${String(a?.id)}`,
    );
    expect(JSON.stringify(res.json)).toContain('CONTENT_EGRESS_FORBIDDEN');
  });
});

// last in the file: it names this world's home project for good
describe('a repeat through the Forge door is one of the item’s reporters (BC-3)', () => {
  it('names the second reporter of a signal among the item’s reporters, so a step and the ship reach them', async () => {
    await rows(sql`
      INSERT INTO instance_settings (id, forge_home_project_id) VALUES (1, ${p.open})
      ON CONFLICT (id) DO UPDATE SET forge_home_project_id = ${p.open}
    `);
    const body = {
      kind: 'bug',
      title: 'forge claim refuses a free lease',
      whereSeen: 'cli:forge claim',
      signalKey: 'cli:forge claim:lease-refused',
    };
    const first = ok(await say('viewer', 'POST', '/api/forge/feedback', body), 201);
    const again = await say('other', 'POST', '/api/forge/feedback', body);
    expect(again.status, JSON.stringify(again.json)).toBeLessThan(300);
    const key = String(first.key ?? first.feedback?.key);
    const item = ok(await say('owner', 'GET', `/api/projects/${p.open}/feedback/${key}`))
      .feedback as Doc;
    const reporters = (item.reporters as Doc[]).map((r) => r.id);
    expect(reporters, 'both reporters of the signal').toHaveLength(2);
    expect((item.occurrences as Doc[] | undefined)?.length).toBe(1);
  });
});
