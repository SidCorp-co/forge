import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/namespace.js';
import { replaceCriteria } from '../../src/issues/criteria/service.js';
import { releaseHoldOf } from '../../src/support/ops-release-holds.js';
import { addProjectMember, createTestIssue, createTestUser, rows } from '../helpers/factories.js';
import { seedProduction } from '../helpers/release-world.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/support/owner-promote-act.ts
// @direct-test-of packages/core/src/support/owner-forge-act.ts
// @direct-test-of packages/core/src/support/ops-release-holds.ts
// @direct-test-of packages/core/src/release-batch/release-standing.ts
// @direct-test-of packages/core/src/release-batch/release-view.ts
//
// ISS-1724 (FB-1029, case 38006c71, REQ-125): forge-plugin 3.36.726 to .738 landed and waited on a
// promotion nobody could make: support.release_decision is no operations-room act, release.approve
// applies to a release awaiting approval, release.confirmDeploy to a deploy parked on a confirm. The
// owner's go in chat now promotes a landed release through release.promote, from an operations room
// and a product room, citing his own message; the record names it and the criteria the release carries.

const LANDED = '3.36.738';
const SHIPPED = '3.36.700';

const w = new AgentWorld();
let chat: StandInRocketChat;
let slug = '';
let OPS = '';
let admin = '';
let issueKey = '';

const runOf = async (version: string) =>
  (
    await rows<{ standing: { promoted?: Record<string, unknown> } | null }>(sql`
      SELECT metadata->'standing' AS standing FROM pipeline_runs WHERE release_version = ${version}`)
  )[0]?.standing ?? null;

async function landed(version: string, issueIds: string[]) {
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, finished_at, release_version, release_released_at, metadata)
    VALUES (${randomUUID()}, ${w.projectId}, 'system', 'completed', now(), now(), ${version}, now(),
            ${JSON.stringify({ source: 'release-record', verification: 'landed', branch: 'release/stg', issueIds })}::jsonb)`);
}

type Call = { act?: string; item?: string; cite?: Partial<{ thread: string; message: string }> };
type Out = Record<string, unknown>;

/**
 * `who` writes `text` in `rid`; the room's session makes each call as the owner's act citing that
 * message (or the `cite` the call overrides), through the support door, and the outs come back.
 */
async function say(rid: string, who: typeof chat.alice, text: string, calls: Call[]) {
  const outs: Out[] = [];
  const heard = await w.hear(
    () => chat.sayIn(rid, who, text),
    async (_t, act, message) => {
      for (const c of calls) {
        outs.push(
          await act({
            action: 'owner_forge_act',
            thread: String(message().thread),
            message: String(message().message),
            ...c.cite,
            project: slug,
            act: c.act ?? 'release.promote',
            item: c.item ?? LANDED,
          }),
        );
      }
    },
  );
  return { outs, id: heard.id, thread: String(heard.message.thread) };
}

beforeAll(async () => {
  await w.openAgent({ sharedRoom: true });
  chat = w.stand;
  OPS = chat.rid3;
  const [project] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}`,
  );
  slug = String(project?.slug);
  admin = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, admin, 'admin');
  const viewer = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, viewer, 'viewer');
  const namespace = namespaceFromServerUrl(chat.serverUrl);
  for (const [member, userId] of [
    [chat.alice, admin],
    [chat.bob, viewer],
  ] as const) {
    await db.execute(sql`
      INSERT INTO assistant_speaker_links (source, external_namespace, external_id, external_label, user_id, confirmed_via)
      VALUES ('rocketchat', ${namespace}, ${member.userId}, ${member.username}, ${userId}, 'channel_email_match')`);
  }
  // production deploys from main: a release landing on release/stg is landed, nothing deployed it
  await seedProduction({
    projectId: w.projectId,
    ownerId: w.ownerId,
    probes: 'none',
    trigger: 'on-request',
    others: {
      dev: {
        tier: 'dev',
        deploysFrom: 'dev',
        deployment: { binding: w.devTarget, trigger: 'on-request' },
      },
    },
  });
  const issue = await createTestIssue(w.projectId, w.ownerId, 7700, {
    status: 'open',
    createdAt: new Date(),
  });
  issueKey = issue.key;
  await replaceCriteria(issue.id, [
    { n: 1, statement: 'The owner sees the plugin update' },
    { n: 2, statement: 'The update installs without a restart' },
  ]);
  await landed(LANDED, [issue.id]);
  await landed(SHIPPED, []);
}, 120_000);

afterAll(() => w.stop());

describe("ISS-1724: the owner's go promotes a landed release from every kind of room", () => {
  it('refuses another writer, a message he did not write, a half or unknown version and a release not landed (saying its state); records nothing', async () => {
    const bobs = await say(OPS, chat.bob, 'go ahead and promote it', [{}]);
    expect(code(bobs.outs[0] as Out)).toBe('PERMISSION_FORBIDDEN');
    expect(JSON.stringify(bobs.outs[0])).toContain('releases.approve');
    await db.execute(
      sql`UPDATE pipeline_runs SET metadata = jsonb_set(metadata - 'verification' - 'branch', '{source}', '"release-batch"') WHERE release_version = ${SHIPPED}`,
    );
    const mine = await say(OPS, chat.alice, 'ok promote it', [
      { cite: { message: 'no-such-message' } },
      { item: '3.36' },
      { item: '9.9.9' },
      { item: SHIPPED },
    ]);
    expect(mine.outs.map((o) => code(o))).toEqual([
      'SUPPORT_FORGE_ACT_NOT_HIS_MESSAGE',
      'SUPPORT_RELEASE_VERSION_AMBIGUOUS',
      'SUPPORT_RELEASE_VERSION_AMBIGUOUS',
      'SUPPORT_RELEASE_PROMOTE_NOT_LANDED',
    ]);
    expect(JSON.stringify(mine.outs[3])).toContain('`shipped`');
    expect(await runOf(LANDED)).toBeNull();
  });

  it("the release read names the act for a landed release, in an operations room and for a users' room", async () => {
    const hold = (await releaseHoldOf(w.projectId, LANDED)) as { next: string; approval: string };
    for (const text of [hold.next, hold.approval]) {
      expect(text).toContain('owner_forge_act');
      expect(text).toContain('release.promote');
      expect(text).not.toContain('release_decision');
    }
    const users = (await releaseHoldOf(w.projectId, LANDED, new Date(), true)) as { next: string };
    expect(users.next).toContain('release.promote');
    expect(users.next).not.toContain('release_decision');
  });

  it('promotes from an operations room as the owner, citing his message and the criteria the release carries; a second go is refused', async () => {
    const his = await say(OPS, chat.alice, 'ok, promote 3.36.738', [{}, {}]);
    const [out, again] = his.outs as [Out, Out];
    expect(code(out), JSON.stringify(out)).toBeUndefined();
    expect(code(again)).toBe('SUPPORT_RELEASE_PROMOTE_ALREADY');
    const rec = (await runOf(LANDED))?.promoted as {
      actor: string;
      cited: { message: string; thread: string; rid: string };
      carried: { issue: string; n: number }[];
    };
    expect(rec.actor).toBe(admin);
    expect(rec.cited).toMatchObject({ message: his.id, thread: his.thread, rid: OPS });
    expect(rec.carried.map((c) => `${c.issue} c${c.n}`)).toEqual([
      `${issueKey} c1`,
      `${issueKey} c2`,
    ]);
    expect(JSON.stringify(out)).toContain('2 criteria');
    // the wait turned: its next text no longer offers the act
    const hold = (await releaseHoldOf(w.projectId, LANDED)) as { next: string };
    expect(hold.next).not.toContain('release.promote');
    const acts = await rows<{ kind: string }>(sql`
      SELECT kind FROM support_actions WHERE tool = 'owner_forge_act' AND input->>'act' = 'release.promote'`);
    expect(acts.filter((a) => a.kind === 'operation')).toHaveLength(1);
  });

  it('is reachable from a product room, and refuses a release a master settled as served', async () => {
    await landed('3.36.739', []);
    await db.execute(sql`
      UPDATE pipeline_runs SET metadata = metadata || '{"standing":{"settled":{"kind":"live","why":"served","evidence":"curl says so on prod","actor":"x","at":"2026-12-01T00:00:00Z"}}}'::jsonb
       WHERE release_version = '3.36.739'`);
    await landed('3.36.740', []);
    const room = await say(chat.rid, chat.alice, 'ok go, promote 3.36.740', [
      { item: '3.36.739' },
      { item: '3.36.740' },
    ]);
    expect(code(room.outs[0] as Out), JSON.stringify(room.outs[0])).toBe(
      'SUPPORT_RELEASE_PROMOTE_SETTLED',
    );
    expect(code(room.outs[1] as Out), JSON.stringify(room.outs[1])).toBeUndefined();
    expect(room.outs[1]).toMatchObject({ act: 'release.promote', key: '3.36.740', project: slug });
    expect((await runOf('3.36.740'))?.promoted?.cited).toMatchObject({ rid: chat.rid });
    expect(await runOf('3.36.739')).not.toHaveProperty('promoted');
  });
});
