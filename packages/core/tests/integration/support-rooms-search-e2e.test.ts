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
// ISS-1607: a room agent searches ITS project's rooms and cases: another project's room or case is refused by name, its own is answered, a credential in a
// line never leaves, and the owner's operations room is not a users' agent's to read.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new AgentWorld();
let sibling = { id: '', slug: '' };
let theirCase = '';
let ownCase = '';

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

afterAll(() => w.stop());

type Out = Record<string, unknown>;

async function asAgent(does: (act: (a: Out) => Promise<Out>) => Promise<void>) {
  let started = false;
  let done = false;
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
  it('refuses a room no bound room of its project holds, by name', async () => {
    let out: Out = {};
    await asAgent(async (act) => {
      out = await act({ action: 'thread', thread: 'any', room: w.stand.rid3 });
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
        await act({ action: 'search', query: 'quokka', in: 'rooms', project: sibling.slug }),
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
