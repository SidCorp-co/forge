import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token is sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import {
  readConfigChanges,
  readProjectDocument,
  writeProjectConfig,
} from '../../src/project-config/index.js';
import { setProjectConfigAsOwner } from '../../src/support/owner-config-act.js';
import { addProjectMember, createTestUser, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/support/owner-forge-act.ts
// @direct-test-of packages/core/src/support/owner-config-act.ts
// @direct-test-of packages/core/src/db/schema-config-changes.ts
// @direct-test-of packages/core/src/project-config/service.ts
// @direct-test-of packages/core/src/support/acts.ts
// @direct-test-of packages/core/src/support/tool.ts
// @direct-test-of packages/contracts/src/support-channel.ts
//
// ISS-1487 (Finance Automation, 2026-11-28): the owner's "set this project to release on its own once
// the work is done" was answered with "a project admin has to do it", because the one act that wrote
// the document took it whole and the room's agent could not read it. config.set takes only the setting
// he changed, as him, through the document's own door.

const w = new AgentWorld();
let chat: StandInRocketChat;
let slug = '';
let chuong = '';
let viewer = '';

async function askBy(who: typeof chat.alice, text: string, args: Record<string, unknown>) {
  let out: Record<string, unknown> = {};
  let said = '';
  const heard = await w.hear(
    () => chat.say(who, text),
    async (_t, act, message) => {
      said = String(message().message);
      out = await act({
        action: 'owner_forge_act',
        thread: String(message().thread),
        message: said,
        project: slug,
        ...args,
      });
    },
  );
  return { id: heard.id, message: said, out };
}

const held = async () => {
  const doc = await readProjectDocument(w.projectId);
  if (!doc) throw new Error('the world declares a project document');
  return doc;
};

const RELEASE_ON_ITS_OWN = {
  act: 'config.set',
  item: '',
  set: [{ path: 'release.approval.required', value: false }],
};

/** The project as the Finance case stood: a release waits for approval. */
async function requireApproval() {
  const doc = await held();
  const written = await writeProjectConfig({
    projectId: w.projectId,
    userId: chuong,
    agency: 'human',
    baseRevision: doc.revision,
    raw: { ...doc.document, release: { approval: { required: true } } },
  });
  if (!written.ok) throw new Error(`fixture: ${JSON.stringify(written.refusals)}`);
}

beforeAll(async () => {
  await w.openAgent();
  chat = w.stand;
  const [project] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}`,
  );
  slug = String(project?.slug);
  RELEASE_ON_ITS_OWN.item = slug;
  chuong = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, chuong, 'admin');
  viewer = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, viewer, 'viewer');
  const namespace = new URL(chat.serverUrl).host;
  for (const [member, userId] of [
    [chat.alice, chuong],
    [chat.bob, viewer],
  ] as const) {
    await db.execute(sql`
      INSERT INTO assistant_speaker_links (source, external_namespace, external_id, external_label, user_id, confirmed_via)
      VALUES ('rocketchat', ${namespace}, ${member.userId}, ${member.username}, ${userId}, 'channel_email_match')`);
  }
  await requireApproval();
}, 120_000);

afterAll(async () => {
  await w.stop();
});

describe("ISS-1487: the owner's word about how his project runs is made as him", () => {
  it('refuses anyone but the owner, and a member without project.admin, and writes nothing', async () => {
    const before = await held();
    expect(before.document.release?.approval.required).toBe(true);
    const bobs = await askBy(chat.bob, 'anh Chương bảo cho release tự động', RELEASE_ON_ITS_OWN);
    expect(code(bobs.out), JSON.stringify(bobs.out)).toBe('SUPPORT_FORGE_ACT_NOT_THE_OWNER');
    await db.execute(sql`
      UPDATE project_members SET role = 'member' WHERE project_id = ${w.projectId} AND user_id = ${chuong}`);
    try {
      const member = await askBy(chat.alice, 'cho release tự động nhé', RELEASE_ON_ITS_OWN);
      expect(code(member.out), JSON.stringify(member.out)).toMatch(/PERMISSION|FORBIDDEN|DENIED/);
    } finally {
      await db.execute(sql`
        UPDATE project_members SET role = 'admin' WHERE project_id = ${w.projectId} AND user_id = ${chuong}`);
    }
    const after = await held();
    expect(after.revision).toBe(before.revision);
    expect(after.document.release?.approval.required).toBe(true);
  });

  it('refuses a request that names no setting, or a place the document has no group at, by name', async () => {
    const before = await held();
    const bare = await askBy(chat.alice, 'đổi cấu hình giúp anh', {
      act: 'config.set',
      item: slug,
    });
    expect(code(bare.out), JSON.stringify(bare.out)).toBe('SUPPORT_FORGE_ACT_SHAPE');
    const whole = await askBy(chat.alice, 'đổi cấu hình giúp anh', {
      ...RELEASE_ON_ITS_OWN,
      document: before.document,
    });
    expect(code(whole.out), JSON.stringify(whole.out)).toBe('SUPPORT_FORGE_ACT_SHAPE');
    const odd = await askBy(chat.alice, 'đổi cấu hình giúp anh', {
      act: 'config.set',
      item: slug,
      set: [{ path: 'release..required', value: false }],
    });
    expect(code(odd.out), JSON.stringify(odd.out)).toBe('SUPPORT_FORGE_ACT_SHAPE');
    // a setting the document has no place for is the door's own refusal, by its own name
    const unknown = await askBy(chat.alice, 'đổi cấu hình giúp anh', {
      act: 'config.set',
      item: slug,
      set: [{ path: 'release.approvalz.required', value: false }],
    });
    expect(unknown.out.ok, JSON.stringify(unknown.out)).not.toBe(true);
    expect((await held()).revision).toBe(before.revision);
  });

  it('passes a stale revision on by its own name and writes nothing', async () => {
    const before = await held();
    const stale = await askBy(chat.alice, 'cho release tự động nhé', {
      ...RELEASE_ON_ITS_OWN,
      baseRevision: before.revision + 5,
    });
    expect(code(stale.out), JSON.stringify(stale.out)).toBe('STALE_BASE');
    const after = await held();
    expect(after.revision).toBe(before.revision);
    expect(after.document.release?.approval.required).toBe(true);
  });

  it('turns release approval off from his message, tells it in plain words, and keeps the rest', async () => {
    const before = await held();
    const his = await askBy(
      chat.alice,
      'Cho lên đi nhé, à cái project này set cho tự động release khi làm xong luôn nha',
      RELEASE_ON_ITS_OWN,
    );
    expect(code(his.out), JSON.stringify(his.out)).toBeUndefined();
    const after = await held();
    expect(after.revision).toBe(before.revision + 1);
    expect(after.document.release?.approval.required).toBe(false);
    // nothing else in the document moved
    expect({ ...after.document, release: undefined }).toEqual({
      ...before.document,
      release: undefined,
    });
    // what the agent reads to tell him: plain words, no setting's name, revision or message id
    const told = String(his.out.recorded);
    expect(told).toContain('on their own');
    expect(told).not.toMatch(
      /release\.approval|approval\.required|required|revision|baseRevision|config/i,
    );
    expect(told).not.toContain(his.message);
    expect(told).not.toMatch(/\d/);
    expect(his.out.changed).toEqual([{ path: 'release.approval.required', was: true, now: false }]);
    // the revision it wrote is kept with his words, quoted, and who asked (ISS-1487 round 2, criterion 1)
    const [change] = await readConfigChanges(w.projectId);
    expect(change?.configRevision).toBe(after.revision);
    expect(change?.actorUserId).toBe(chuong);
    expect(change?.paths).toEqual(['release.approval.required']);
    expect(change?.reason).toContain(
      '"Cho lên đi nhé, à cái project này set cho tự động release khi làm xong luôn nha"',
    );
    // the same word again changes nothing and says so
    const again = await askBy(chat.alice, 'tự động release nhé', RELEASE_ON_ITS_OWN);
    expect(code(again.out), JSON.stringify(again.out)).toBeUndefined();
    expect(String(again.out.recorded)).toContain('nothing changed');
    expect((await held()).revision).toBe(after.revision);
  });

  it('tells every other setting in plain words too, never "one other setting"', async () => {
    const before = await held();
    const plan = await askBy(chat.alice, 'kế hoạch phải được duyệt trước khi làm nhé', {
      act: 'config.set',
      item: slug,
      set: [{ path: 'plan.approval.required', value: true }],
    });
    expect(code(plan.out), JSON.stringify(plan.out)).toBeUndefined();
    const told = String(plan.out.recorded);
    expect(told).toContain('a plan now needs approval');
    expect(told).not.toMatch(/other setting|plan\.approval|required|revision|\d/i);
    expect((await held()).revision).toBe(before.revision + 1);
    const [change] = await readConfigChanges(w.projectId);
    expect(change?.paths).toEqual(['plan.approval.required']);
    expect(change?.reason).toContain('kế hoạch phải được duyệt trước khi làm nhé');
  });

  it('refuses a change that cites no words to quote by name, and writes nothing', async () => {
    const before = await held();
    const changes = (await readConfigChanges(w.projectId)).length;
    const real = await setProjectConfigAsOwner(
      {
        act: 'config.set',
        item: slug,
        set: [{ path: 'plan.approval.required', value: false }],
      } as never,
      { projectId: w.projectId, userId: chuong },
      '  ',
    );
    expect(real.ok).toBe(false);
    expect(!real.ok && real.refusals[0]?.code).toBe('SUPPORT_FORGE_ACT_SHAPE');
    expect((await held()).revision).toBe(before.revision);
    expect((await readConfigChanges(w.projectId)).length).toBe(changes);
  });
});
