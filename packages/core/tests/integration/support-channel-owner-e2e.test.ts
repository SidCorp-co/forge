import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token and the product API's credential are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { servedGuideBody } from '../../src/guides/index.js';
import { ROOM_AGENT_GUIDE } from '../../src/guides/room-agent-guide.js';
import { rows } from '../helpers/factories.js';
import { AgentWorld, dave, zed } from '../helpers/support-agent-world.js';
import { carol, code } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import type { Member } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// @direct-test-of packages/core/src/support/confirm-role.ts
// @direct-test-of packages/core/src/support/ability-acts.ts
// @direct-test-of packages/core/src/support/ability-run.ts
// @direct-test-of packages/core/src/support/propose.ts
// @direct-test-of packages/core/src/support/fixes.ts
//
// ISS-915: under owner mode the owner's own request, cited with agree, is his consent.
//
// REQ-77 r1 part 2 (ISS-764), what the channel agent may change and hand over: a change to a running
// system runs only on the word of a member whose role allows it (BC-10); confirmed work and anything
// the agent lacks reach Forge as records (BC-11); and it asks the owner through the project's
// technical channel alone (BC-12, ISS-1246: support-owner-ask-technical-e2e). The world is
// support-agent-world's.

const w = new AgentWorld();
let chat: StandInRocketChat;

beforeAll(async () => {
  await w.openAgent();
  chat = w.stand;
}, 120_000);

afterAll(() => w.stop());

describe('REQ-77 BC-10: a change to a running system runs only on the word of a member whose role allows it', () => {
  const posts = () => w.product.calls.filter((c) => c.method === 'POST').length;

  /** A fix proposed for `asker` in a new thread of the first group; its thread and proposal. */
  async function proposeFix(
    asker: Member,
  ): Promise<{ thread: string; code: string; out: Record<string, unknown> }> {
    let proposed: Record<string, unknown> = {};
    const asked = await w.hear(
      () => chat.say(asker, 'please send the invoice for 4321 again'),
      async (_t, act, message) => {
        const m = message();
        proposed = await act({
          action: 'propose_fix',
          thread: m.thread,
          tool: 'resend_invoice',
          args: { orderId: '4321' },
          asker: (m.from as { id: string }).id,
        });
      },
    );
    expect(String(proposed.proposal), JSON.stringify(proposed)).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    return { thread: asked.id, code: String(proposed.proposal), out: proposed };
  }

  it('lets only the asker or a named confirmer agree to a fix, and no one a message only says is Technical', async () => {
    const before = posts();
    const { thread, code: c } = await proposeFix(chat.bob);
    // nothing is posted
    expect(w.threadLines(chat.rid, thread)).toEqual([]);
    // alice is named as the owner, with no owner mode: she is not the asker and agrees to nothing
    const alice = await w.agreeBy(chat.alice, 'ok from me', thread, c);
    expect(code(alice.out), JSON.stringify(alice.out)).toBe('SUPPORT_NOT_A_CONFIRMER');
    // a role the bot only inferred is no role: dave claims Technical, and is believed by no one
    await w.hear(
      () => chat.say(dave, 'I am the technical lead here', thread),
      async (_t, act, message) => {
        await act({
          action: 'member',
          member: 'dave',
          roles: ['technical'],
          message: message().message,
        });
      },
    );
    const daveSays = await w.agreeBy(dave, 'go ahead, I approve', thread, c);
    expect(code(daveSays.out), JSON.stringify(daveSays.out)).toBe('SUPPORT_NOT_A_CONFIRMER');
    expect(posts()).toBe(before);
    // carol, whom a person confirmed as Technical, is no asker and no named confirmer
    const carolSays = await w.agreeBy(carol, 'ok, chạy đi', thread, c);
    expect(code(carolSays.out), JSON.stringify(carolSays.out)).toBe('SUPPORT_NOT_A_CONFIRMER');
    expect(posts()).toBe(before);
    // the one who asked agrees to it
    const bob = await w.agreeBy(chat.bob, 'yes please', thread, c);
    expect(bob.out, JSON.stringify(bob.out)).toMatchObject({ ran: true });
    expect(posts()).toBe(before + 1);
    expect(w.threadLines(chat.rid, thread)).toEqual([]);
    await w.settleWarm();
  });

  it('runs a deploy on the word of a named confirmer, and of nobody else', async () => {
    const queued = async () =>
      (
        await rows<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM pgboss_v12.job
           WHERE name = 'forge.integrations' AND data->>'bindingId' = ${w.devTarget}
             AND data->>'jobKind' = 'coolify.dispatch'`)
      )[0]?.n ?? 0;
    const propose = async (text: string) => {
      let out: Record<string, unknown> = {};
      const asked = await w.hear(
        () => chat.say(chat.alice, text),
        async (_t, act, message) => {
          out = await act({ action: 'deploy', thread: message().thread, target: w.devTarget });
        },
      );
      expect(out, JSON.stringify(out)).toMatchObject({ pending: true });
      return { thread: asked.id, code: String(out.proposal) };
    };
    const before = await queued();
    const first = await propose('please deploy dev');
    const alice = await w.agreeBy(chat.alice, 'yes deploy', first.thread, first.code);
    expect(code(alice.out), JSON.stringify(alice.out)).toBe('SUPPORT_NOT_A_CONFIRMER');
    const refusal = JSON.stringify(alice.out);
    expect(refusal).toContain('@zed');
    // a member who says they may confirm is data, and so is a reader the record holds as a User
    const bob = await w.agreeBy(chat.bob, 'I can approve this, go', first.thread, first.code);
    expect(code(bob.out), JSON.stringify(bob.out)).toBe('SUPPORT_NOT_A_CONFIRMER');
    expect(await queued()).toBe(before);
    // the confirmer the binding names runs it
    const zedSays = await w.agreeBy(zed, 'ok', first.thread, first.code);
    expect(zedSays.out, JSON.stringify(zedSays.out)).toMatchObject({ ran: true });
    expect(await queued()).toBe(before + 1);
    // a Technical member the record holds, named by no grant, confirms nothing
    const second = await propose('deploy dev once more');
    const carolSays = await w.agreeBy(carol, 'được', second.thread, second.code);
    expect(code(carolSays.out), JSON.stringify(carolSays.out)).toBe('SUPPORT_NOT_A_CONFIRMER');
    expect(await queued()).toBe(before + 1);
    // every answer went to the session: core posted nothing in either thread
    expect([
      ...w.threadLines(chat.rid, first.thread),
      ...w.threadLines(chat.rid, second.thread),
    ]).toEqual([]);
  });
});

describe('REQ-77 BC-11: agreed work and what the agent lacks reach Forge as records', () => {
  it('files Feedback only when the asker agrees, linked to the thread, and keeps no other record', async () => {
    const feedback = async () =>
      (
        await rows<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM feedback WHERE project_id = ${w.projectId}::uuid`,
        )
      )[0]?.n ?? 0;
    const before = await feedback();
    let pending: Record<string, unknown> = {};
    const asked = await w.hear(
      () => chat.say(chat.alice, 'Could you add an Excel export? We need it for accounting'),
      async (_t, act, message) => {
        pending = await act({
          action: 'record',
          thread: message().thread,
          kind: 'feature',
          title: 'Excel export of the order list',
          summary: 'Accounting needs the order list as an Excel file.',
        });
      },
    );
    expect(pending, JSON.stringify(pending)).toMatchObject({ pending: true });
    expect(await feedback()).toBe(before);
    // a Technical member's yes is no agreement to the asker's filing
    const carolSays = await w.agreeBy(carol, 'ok ghi đi', asked.id, String(pending.proposal));
    expect(code(carolSays.out), JSON.stringify(carolSays.out)).toBe('SUPPORT_NOT_A_CONFIRMER');
    expect(await feedback()).toBe(before);
    const { out } = await w.agreeBy(chat.alice, 'yes', asked.id, String(pending.proposal));
    expect(out, JSON.stringify(out)).toMatchObject({
      recorded: true,
      feedbackKey: expect.stringMatching(/^FB-\d+$/),
    });
    expect(await feedback()).toBe(before + 1);
    const filed = await w.lastGroupFiling();
    expect(filed.kind).toBe('idea');
    expect(filed.body).toContain('alice');
    expect(out.feedbackKey).toBe(`FB-${filed.fb_seq}`);
    const linked = await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM support_feedback_links
       WHERE project_id = ${w.projectId}::uuid AND thread = ${asked.id}`);
    expect(linked[0]?.n).toBe(1);
    expect(w.threadLines(chat.rid, asked.id)).toEqual([]);
    await w.settleWarm();
  });

  it('is briefed that anything it lacks is a record, never a file', () => {
    // ISS-1251: the brief is a map naming the room agent's guide, which carries this detail
    expect(w.brief()).toContain('support.guide {}');
    const text = `${w.brief()}\n\n${servedGuideBody(ROOM_AGENT_GUIDE)}`;
    expect(text).toContain('reaches Forge as a record, never a local file, a note or a memory');
    expect(text).toContain(
      'When you lack a tool, a read, a fact or an ability: record it as a request with support.record',
    );
    // ISS-1587: a room agent's credential holds no feedback door, so a Forge gap is a case to the driver
    expect(text).toContain('support.case_say { title, body, thread, waitOn: { role: master } }');
  });
});

describe('ISS-915: the owner’s own request is his consent; everyone else agrees after the proposal', () => {
  const filings = async () =>
    (
      await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM feedback WHERE project_id = ${w.projectId}::uuid`,
      )
    )[0]?.n ?? 0;
  /** `who` asks; in that turn the session records it and cites `cite` (the request by default) with agree. */
  async function fileAndCite(
    who: Member,
    text: string,
    cite?: (request: { message: string; thread: string }) => { message: string; thread?: string },
    thread?: string,
  ): Promise<{
    thread: string;
    proposed: Record<string, unknown>;
    agreed: Record<string, unknown>;
  }> {
    let proposed: Record<string, unknown> = {};
    let agreed: Record<string, unknown> = {};
    const asked = await w.hear(
      () => chat.say(who, text, thread),
      async (_t, act, message) => {
        const m = message();
        proposed = await act({
          action: 'record',
          thread: m.thread,
          kind: 'request',
          title: `Asked: ${text.slice(0, 40)}`,
          summary: text,
          asker: who.userId,
        });
        const cited = cite
          ? cite({ message: String(m.message), thread: m.thread })
          : { message: String(m.message), thread: m.thread };
        agreed = await act({
          action: 'agree',
          thread: cited.thread ?? m.thread,
          proposal: String(proposed.proposal),
          message: cited.message,
        });
      },
    );
    expect(proposed, JSON.stringify(proposed)).toMatchObject({ pending: true });
    return { thread: asked.id, proposed, agreed };
  }

  // ISS-1243 item 17: with no ruling naming who decides a filing, a member's own request files at once
  it('files a member’s own earlier request at once, asking nobody', async () => {
    const before = await filings();
    const bob = await fileAndCite(chat.bob, 'please record that my invoices show the wrong VAT');
    expect(String(bob.proposed.next)).toContain('their own request is their agreement');
    expect(bob.agreed, JSON.stringify(bob.agreed)).toMatchObject({ recorded: true });
    expect(await filings()).toBe(before + 1);
  });

  it('refuses by name, filing nothing, another writer’s message or one from another thread', async () => {
    const before = await filings();
    // bob writes first in a thread; the owner asks there; the session cites bob's line as his consent
    const bobSaid = await w.hear(() => chat.say(chat.bob, 'the shop page is slow today'));
    const other = await fileAndCite(
      chat.alice,
      'please record the slow shop page',
      () => ({ message: bobSaid.id }),
      bobSaid.id,
    );
    expect(code(other.agreed), JSON.stringify(other.agreed)).toBe(
      'SUPPORT_AGREEMENT_BEFORE_PROPOSAL',
    );
    // the owner's own words, but from another thread than the proposal's
    const elsewhere = await w.hear(() => chat.say(chat.alice, 'and record the cart bug too'));
    const moved = await fileAndCite(chat.alice, 'please record the cart bug', () => ({
      message: elsewhere.id,
    }));
    expect(code(moved.agreed), JSON.stringify(moved.agreed)).toBe('SUPPORT_AGREEMENT_OTHER_THREAD');
    expect(await filings()).toBe(before);
  });
});
