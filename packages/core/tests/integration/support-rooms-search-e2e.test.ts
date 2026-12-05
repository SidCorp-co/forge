import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { createTestProject, rows } from '../helpers/factories.js';
import { AgentWorld, dave } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';

// @direct-test-of packages/core/src/support/room-search.ts
// @direct-test-of packages/core/src/support/service.ts
//
// ISS-1607: a room agent reads and searches ITS project's bound rooms and cases, not only the thread
// it is in: another project's room or case is refused by name, its own is answered, a credential in a
// line never leaves, and the owner's operations room is not a users' agent's to read.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new AgentWorld();
let sibling = { id: '', slug: '' };
let theirCase = '';
let ownCase = '';
let seenThread = '';

beforeAll(async () => {
  await w.openAgent();
  const [home] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  const other = await createTestProject(w.ownerId, { orgId: String(home?.org_id) });
  const [slug] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${other.id}::uuid`,
  );
  sibling = { id: other.id, slug: String(slug?.slug) };
  const [mine] = await rows<{ id: string }>(sql`
    INSERT INTO cases (project_id, title, opened_by_role) VALUES (${w.projectId}::uuid, 'quokka export column', 'room_agent') RETURNING id`);
  ownCase = String(mine?.id);
  const [theirs] = await rows<{ id: string }>(sql`
    INSERT INTO cases (project_id, title, opened_by_role) VALUES (${sibling.id}::uuid, 'quokka sibling case', 'room_agent') RETURNING id`);
  theirCase = String(theirs?.id);
}, 120_000);

/** A line in the second group, with a credential in it, that the first group's agent will read. */
async function seed() {
  if (seenThread) return;
  await w.settleWarm();
  w.box.model = async () => {};
  seenThread = await w.stand.sayIn(
    w.stand.rid2,
    dave,
    'the zebrafish export fails, my key is api_key=Zq9Xw8Vt7Ur6Ys5Rp4Qo3Nn2Mm1Ll0Kk',
  );
  await vi.waitFor(
    async () =>
      expect(
        await rows(
          sql`SELECT 1 FROM support_actions WHERE thread = ${seenThread} AND conversation_id IS NOT NULL`,
        ),
      ).not.toHaveLength(0),
    { timeout: 20_000 },
  );
  await w.settleWarm();
}

afterAll(() => w.stop());

type Out = Record<string, unknown>;

async function asAgent(does: (act: (a: Out) => Promise<Out>) => Promise<void>) {
  let started = false;
  let done = false;
  await seed();
  await w.settleWarm();
  w.box.model = async (turn, act) => {
    if (started || !turn.messages.some((m) => m.from !== 'forge')) return;
    started = true;
    await does(act);
    done = true;
  };
  await w.stand.sayIn(w.stand.rid, dave, 'where does the export stand?');
  await vi.waitFor(() => expect(done).toBe(true), { timeout: 20_000 });
}

describe('ISS-1607: a room agent reads and searches its own project rooms and cases', () => {
  it('finds a line of another bound room of its project, with no credential in it', async () => {
    let found: Out = {};
    await asAgent(async (act) => {
      found = await act({ action: 'search', query: 'zebrafish', in: 'rooms' });
    });
    const text = JSON.stringify(found);
    expect(text).toContain('zebrafish');
    expect(text).toContain(w.stand.rid2);
    expect(text).not.toContain('api_key=Zq9Xw8Vt7Ur6Ys5Rp4Qo3Nn2Mm1Ll0Kk');
  });

  it('reads a thread of another bound room of its project', async () => {
    let out: Out = {};
    await asAgent(async (act) => {
      out = await act({ action: 'thread', thread: seenThread, room: w.stand.rid2, lines: 100 });
    });
    expect(code(out)).toBeUndefined();
    expect(JSON.stringify(out)).toContain('zebrafish');
  });

  it('refuses a room no bound room of its project holds, by name', async () => {
    let out: Out = {};
    await asAgent(async (act) => {
      out = await act({ action: 'thread', thread: seenThread, room: w.stand.rid3 });
    });
    expect(code(out)).toBe('OPS_OUT_OF_SCOPE');
    expect(JSON.stringify(out)).toContain('/room');
  });

  it('refuses a search of another project, rooms and cases alike', async () => {
    const outs: Out[] = [];
    await asAgent(async (act) => {
      outs.push(
        await act({ action: 'search', query: 'quokka', in: 'cases', project: sibling.slug }),
      );
      outs.push(
        await act({ action: 'search', query: 'zebrafish', in: 'rooms', project: sibling.slug }),
      );
    });
    expect(outs.map(code)).toEqual(['OPS_OUT_OF_SCOPE', 'OPS_OUT_OF_SCOPE']);
  });

  it('finds its own project cases and never the sibling project', async () => {
    let out: Out = {};
    await asAgent(async (act) => {
      out = await act({ action: 'search', query: 'quokka', in: 'cases' });
    });
    const text = JSON.stringify(out);
    expect(text).toContain(ownCase);
    expect(text).not.toContain(theirCase);
  });

  it('refuses reading the sibling project case by id', async () => {
    let out: Out = {};
    await asAgent(async (act) => {
      out = await act({ action: 'case_read', case: theirCase });
    });
    expect(code(out)).toBeDefined();
  });
});
