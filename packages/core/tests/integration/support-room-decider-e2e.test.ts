import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token and the product API's credential are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { AgentWorld, agentBlock, dave } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import type { Member } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/deciders.ts
// @direct-test-of packages/core/src/support/fixes.ts
// @direct-test-of packages/core/src/support/confirm-role.ts
// @direct-test-of packages/core/src/support/channel.ts
// @direct-test-of packages/core/src/support/channel-read.ts
// @direct-test-of packages/core/src/support/propose.ts
// @direct-test-of packages/core/src/support/thread-messages.ts
// @direct-test-of packages/core/src/knowledge/ruling-deciders.ts
// @direct-test-of packages/core/src/knowledge/upsert.ts
// @direct-test-of packages/core/src/support/brief-grant.ts
// @direct-test-of packages/core/src/integrations/rocketchat/support-binding.ts
//
// REQ-90 BC-11, BC-12 (ISS-1110): a ruling scopes who agrees to an act by its target project, or names
// any member of the room (`*`); and a persona that states a rule for who agrees which the grants and
// rulings do not hold (FB-566) is refused at save, naming both and the act.
//
// ISS-1042 (owner ruling 2026-11-06, "read what the user means; never make them follow a text form"):
// sidpeak's room decider is tuyendtb, from the project's 2026-11-05 ruling. ISS-1000 made her plain go
// count only after a `support.rule { decides }` typed in the room by the owner or a confirmed
// Technical/Maintenance member. Who decides now comes from the project's rulings: a `rule` knowledge
// entry naming her, written by a master through the knowledge door. Her go in any words, on a proposal
// put to her or in her own request, is her agreement, with no room rule; a person not named is asked
// as before, and the refusal names who can agree.

const tuyen: Member = { userId: 'u-tuyen', username: 'tuyen' };
const RULING = 'release-decider';

const w = new AgentWorld();
let chat: StandInRocketChat;

/** The master's write: the ruling as a `rule` knowledge entry naming its deciders. */
const putRuling = (slug: string, body: Record<string, unknown>) =>
  api(w.owner, 'PUT', `/api/projects/${w.projectId}/knowledge/${slug}`, {
    title: 'Production releases on tuyen’s word',
    body: 'Owner ruling 2026-11-05: in the support room, a release goes ahead on tuyen’s word.',
    kind: 'rule',
    confidence: 'verified',
    source: 'owner ruling 2026-11-05, ISS-1042',
    scope: 'the support room of this project',
    recheckWhen: 'the owner rules again on who decides a release',
    ...body,
  });

beforeAll(async () => {
  await w.openAgent();
  chat = w.stand;
  const set = await w.retarget({
    support: { ...agentBlock([w.devTarget], chat.rid), answers: 'every-message' },
  });
  expect(set.status, JSON.stringify(set.body)).toBeLessThan(300);
  // tuyen is the room's Product member, as the live record holds her; dave a Product member too
  for (const u of ['tuyen', 'dave']) {
    const put = await w.confirm(u, { roles: ['product'] });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
  }
  const ruled = await putRuling(RULING, {
    metadata: { deciders: [{ member: 'tuyen', acts: ['filing'] }] },
  });
  expect(ruled.status, JSON.stringify(ruled.body)).toBe(200);
  await w.settleWarm();
}, 120_000);

afterAll(() => w.stop());

const filings = async () =>
  (
    await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM feedback WHERE project_id = ${w.projectId}::uuid`,
    )
  )[0]?.n ?? 0;

/** The consent core recorded on the proposal settled in `thread`. */
const consentIn = async (thread: string) =>
  (
    await rows<{ actor_key: string; output: unknown }>(sql`
      SELECT actor_key, output FROM support_actions
       WHERE project_id = ${w.projectId}::uuid AND thread = ${thread} AND kind = 'fix_confirmed'`)
  )[0];

/** `who` asks in a new thread; the session records it for them and cites that same message. */
async function ownRecordRequest(who: Member, text: string) {
  let proposed: Record<string, unknown> = {};
  let agreed: Record<string, unknown> = {};
  const asked = await w.hear(
    () => chat.say(who, text),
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
      agreed = await act({
        action: 'agree',
        thread: m.thread,
        proposal: String(proposed.proposal),
        message: String(m.message),
      });
    },
  );
  expect(proposed, JSON.stringify(proposed)).toMatchObject({ pending: true });
  return { thread: asked.id, turn: asked.turn, proposed, agreed };
}

describe('ISS-1042: the member the project’s rulings name as decider agrees in any words', () => {
  it('records her own release request at once, with no room rule, and the brief names her', async () => {
    const before = await filings();
    // nothing typed in the room names her: the record holds no rule at all
    expect((await w.channel()).ruleRows).toEqual([]);

    const own = await ownRecordRequest(tuyen, 'release trước 620 và 621');
    // the session is told her request is her agreement, and which ruling says so
    expect(String(own.proposed.next)).toContain(
      `the project's ruling [knowledge:${RULING}] names them the one who decides`,
    );
    expect(String(own.proposed.next)).toContain('ask them nothing');
    // the session reads the same source: the brief's record names her under the ruling
    expect(own.turn.text).toContain('Who decides, from the project');
    expect(own.turn.text).toContain(
      `@tuyen decides recording work (a filing) [knowledge:${RULING}]`,
    );
    expect(own.agreed, JSON.stringify(own.agreed)).toMatchObject({ recorded: true });
    // policy input, said where it is used: on the answer and on the audit fact
    expect(String(own.agreed.what)).toContain("It counted as @tuyen's agreement");
    expect(await consentIn(own.thread)).toMatchObject({
      actor_key: tuyen.userId,
      output: { consent: 'named_decider', ruling: RULING },
    });
    expect(await filings()).toBe(before + 1);
  });

  it('counts her plain go on a proposal put to her, and asks anyone else as before', async () => {
    // sidpeak, 2026-11-06: the agent put a release to her and she answered "lên luôn nha"
    const before = await filings();
    let proposed: Record<string, unknown> = {};
    const asked = await w.hear(
      () => chat.say(chat.bob, 'cần release bản sửa bảng lương'),
      async (_t, act, message) => {
        const m = message();
        proposed = await act({
          action: 'record',
          thread: m.thread,
          kind: 'request',
          title: 'Release the payslip fix',
          summary: 'Release the payslip fix',
          asker: chat.bob.userId,
        });
      },
    );
    // bob is no decider: the session is told to ask, as before
    expect(proposed, JSON.stringify(proposed)).toMatchObject({ pending: true });
    expect(String(proposed.next)).toContain('Ask ');
    const proposal = String(proposed.proposal);
    // dave, a Product member no ruling names, answers first: refused, naming who can agree
    const daveSays = await w.agreeBy(dave, 'ok release', asked.id, proposal);
    expect(code(daveSays.out), JSON.stringify(daveSays.out)).toBe('SUPPORT_NOT_A_CONFIRMER');
    expect(JSON.stringify(daveSays.out)).toContain(
      "@tuyen, whom the project's rulings name as deciding recording work (a filing)",
    );
    const tuyenSays = await w.agreeBy(tuyen, 'lên luôn nha', asked.id, proposal);
    expect(tuyenSays.out, JSON.stringify(tuyenSays.out)).toMatchObject({ recorded: true });
    expect(String(tuyenSays.out.what)).toContain("It counted as @tuyen's agreement");
    expect(await consentIn(asked.id)).toMatchObject({
      actor_key: tuyen.userId,
      output: { consent: 'named_decider', ruling: RULING },
    });
    expect(await filings()).toBe(before + 1);
  });

  it('still refuses anyone else’s earlier request by name, teaching who counts', async () => {
    const before = await filings();
    const bob = await ownRecordRequest(chat.bob, 'please record that my payslips show no overtime');
    expect(String(bob.proposed.next)).not.toContain('their own request');
    expect(code(bob.agreed), JSON.stringify(bob.agreed)).toBe('SUPPORT_AGREEMENT_BEFORE_PROPOSAL');
    expect(JSON.stringify(bob.agreed)).toContain("whom the project's rulings name as deciding");
    expect(await filings()).toBe(before);
  });

  it('counts her for the acts the ruling names only: her own deploy request still waits', async () => {
    let proposed: Record<string, unknown> = {};
    let agreed: Record<string, unknown> = {};
    await w.hear(
      () => chat.say(tuyen, 'deploy dev đi'),
      async (_t, act, message) => {
        const m = message();
        proposed = await act({ action: 'deploy', thread: m.thread, target: w.devTarget });
        agreed = await act({
          action: 'agree',
          thread: m.thread,
          proposal: String(proposed.proposal),
          message: String(m.message),
        });
      },
    );
    expect(proposed, JSON.stringify(proposed)).toMatchObject({ pending: true });
    expect(code(agreed), JSON.stringify(agreed)).toBe('SUPPORT_AGREEMENT_BEFORE_PROPOSAL');
    expect(JSON.stringify(agreed)).toContain(
      "the project's rulings name nobody who decides a deploy",
    );
  });

  it('refuses the old room-typed decides by name, and a rule said in the room names nobody', async () => {
    let refused: Record<string, unknown> = {};
    let kept: Record<string, unknown> = {};
    await w.hear(
      () => chat.say(chat.alice, 'Khi dave xin release thì ghi luôn, đừng hỏi lại'),
      async (_t, act, message) => {
        const m = message();
        const rule = {
          action: 'rule',
          thread: m.thread,
          message: m.message,
          text: 'When @dave asks for a release, record it at once.',
        };
        refused = await act({ ...rule, decides: { member: 'dave', acts: ['filing'] } });
        kept = await act(rule);
      },
    );
    // gone from the rule's shape: a caller still sending it is refused naming it, and nothing is kept
    expect(code(refused), JSON.stringify(refused)).toBe('BAD_REQUEST');
    expect(JSON.stringify(refused)).toContain('Unrecognized key: \\"decides\\"');
    expect(kept, JSON.stringify(kept)).toMatchObject({ rule: expect.any(String) });
    expect(kept).not.toHaveProperty('decides');
    // the owner's rule is kept as words, and dave's own request still waits for his plain yes
    const ruleRows = (await w.channel()).ruleRows as Record<string, unknown>[];
    expect(ruleRows).toHaveLength(1);
    expect(ruleRows[0]).not.toHaveProperty('decides');
    const before = await filings();
    const own = await ownRecordRequest(dave, 'release trước 630');
    expect(String(own.proposed.next)).not.toContain('their own request');
    expect(code(own.agreed), JSON.stringify(own.agreed)).toBe('SUPPORT_AGREEMENT_BEFORE_PROPOSAL');
    expect(await filings()).toBe(before);
  });

  it('refuses a ruling naming its deciders wrongly, by name, with the shape that is valid', async () => {
    const act = await putRuling('bad-act', {
      // a release's go is an act a ruling names since ISS-1383; a merge is none
      metadata: { deciders: [{ member: 'tuyen', acts: ['merge'] }] },
    });
    expect(act.status, JSON.stringify(act.body)).toBe(422);
    expect(JSON.stringify(act.body)).toContain('KNOWLEDGE_DECIDERS_SHAPE');
    expect(JSON.stringify(act.body)).toContain('/metadata/deciders/0/acts/0');
    expect(JSON.stringify(act.body)).toContain(
      'acts: (fix | filing | deploy | command | build | release | accept | reopen)[]',
    );
    const guide = await putRuling('not-a-rule', {
      kind: 'guide',
      metadata: { deciders: [{ member: 'tuyen', acts: ['filing'] }] },
    });
    expect(guide.status, JSON.stringify(guide.body)).toBe(422);
    expect(JSON.stringify(guide.body)).toContain('only a ruling, an entry of kind `rule`');
    const nobody = await putRuling('nobody', { metadata: { deciders: [] } });
    expect(nobody.status, JSON.stringify(nobody.body)).toBe(422);
    expect(JSON.stringify(nobody.body)).toContain('KNOWLEDGE_DECIDERS_SHAPE');
    // none of them was stored
    const stored = await rows<{ slug: string }>(sql`
      SELECT slug FROM knowledge_entries WHERE project_id = ${w.projectId}::uuid
         AND slug IN ('bad-act', 'not-a-rule', 'nobody')`);
    expect(stored).toEqual([]);
  });

  // ISS-1243 item 17: with no ruling left naming who decides a filing, Forge's default files any
  // asker's own request at once, hers as anyone's, and names no ruling for it
  it('stops counting her as decider once the ruling is gone, and the brief stops naming her', async () => {
    const gone = await api(w.owner, 'DELETE', `/api/projects/${w.projectId}/knowledge/${RULING}`);
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    const before = await filings();
    const own = await ownRecordRequest(tuyen, 'release trước 640'); // i18n-allow: a member's message
    expect(own.turn.text).not.toContain('@tuyen decides');
    expect(String(own.proposed.next)).toContain(
      'no ruling of the project names who decides a filing',
    );
    expect(own.agreed, JSON.stringify(own.agreed)).toMatchObject({ recorded: true });
    expect(await consentIn(own.thread)).toMatchObject({ output: { consent: 'own_request' } });
    expect(await filings()).toBe(before + 1);
  });
});

describe('ISS-1106: a request from before the session’s restart is cited, never asked again', () => {
  // ISS-1106 (FB-564): her request was written before the session's restart, so it was never handed
  // to the session that records it. The thread read and the record's answer both carry its id, and
  // the session cites it at once, never asking her again.
  it('hands the session the id of a request it was never handed, and cites it as her agreement', async () => {
    // the ruling naming her again, which the block above took away
    const ruled = await putRuling(RULING, {
      metadata: { deciders: [{ member: 'tuyen', acts: ['filing'] }] },
    });
    expect(ruled.status, JSON.stringify(ruled.body)).toBe(200);
    const before = await filings();
    const asked = await w.hear(() => chat.say(tuyen, 'Làm trên adminhub đi'));
    let read: Record<string, unknown> = {};
    let proposed: Record<string, unknown> = {};
    let agreed: Record<string, unknown> = {};
    await w.hear(
      () => chat.say(chat.bob, 'mình cũng cần cái này', asked.id),
      async (turn, act) => {
        // the session after its restart is handed bob's line alone, never her request
        expect(turn.messages.map((m) => m.message)).not.toContain(asked.id);
        read = await act({ action: 'thread', thread: asked.id });
        proposed = await act({
          action: 'record',
          thread: asked.id,
          kind: 'request',
          title: 'Do it on adminhub',
          summary: 'Do it on adminhub, as tuyen asked',
          asker: tuyen.userId,
        });
        agreed = await act({
          action: 'agree',
          thread: asked.id,
          proposal: String(proposed.proposal),
          message: String(proposed.message),
        });
      },
    );
    // the tool's list comes back spread over its indexes
    const lines = Object.entries(read)
      .filter(([k]) => /^\d+$/.test(k))
      .map(([, v]) => v as { id?: string | null; from: string | null; text: string });
    expect(lines.find((l) => l.text === 'Làm trên adminhub đi')).toMatchObject({
      id: asked.id,
      from: 'tuyen',
    });
    expect(proposed, JSON.stringify(proposed)).toMatchObject({ pending: true, message: asked.id });
    expect(String(proposed.next)).toContain(`message: "${asked.id}"`);
    expect(agreed, JSON.stringify(agreed)).toMatchObject({ recorded: true });
    expect(await consentIn(asked.id)).toMatchObject({ actor_key: tuyen.userId });
    expect(await filings()).toBe(before + 1);
  });
});

describe('REQ-90 BC-11, BC-12: one rule for who agrees to an act, scoped by target', () => {
  const FB_566 =
    'A request for work from anyone in the room is yours: when it is clear, record it at once, and never end with if chuongld agrees.';
  const home = async () =>
    (
      await rows<{ slug: string }>(sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`)
    )[0]?.slug as string;

  it('refuses a persona saying anyone may have work recorded at once, naming the persona, the grants and the act', async () => {
    const set = await w.retarget({
      support: {
        ...agentBlock([w.devTarget], chat.rid),
        answers: 'every-message',
        persona: FB_566,
      },
    });
    expect(set.status, JSON.stringify(set.body)).toBe(422);
    const said = JSON.stringify(set.body);
    expect(said).toContain('SUPPORT_BRIEF_CONTRADICTS_GRANT');
    expect(said).toContain('/support/persona');
    expect(said).toContain('recording work (a filing)');
  });

  it('records any member’s own request for a filing on the project a ruling scopes to any member, and the persona saying so saves', async () => {
    const scoped = await putRuling('anyone-files-here', {
      metadata: { deciders: [{ member: '*', acts: ['filing'], targets: [await home()] }] },
    });
    expect(scoped.status, JSON.stringify(scoped.body)).toBe(200);
    const set = await w.retarget({
      support: {
        ...agentBlock([w.devTarget], chat.rid),
        answers: 'every-message',
        persona: FB_566,
      },
    });
    expect(set.status, JSON.stringify(set.body)).toBeLessThan(300);
    const before = await filings();
    const own = await ownRecordRequest(chat.bob, 'please record that the export button is missing');
    expect(own.agreed, JSON.stringify(own.agreed)).toMatchObject({ recorded: true });
    expect(await consentIn(own.thread)).toMatchObject({
      output: { consent: 'named_decider', ruling: 'anyone-files-here' },
    });
    expect(await filings()).toBe(before + 1);
  });

  it('counts nobody where the ruling names another target, so the asker is asked as before', async () => {
    const moved = await putRuling('anyone-files-here', {
      metadata: { deciders: [{ member: '*', acts: ['filing'], targets: ['another-project'] }] },
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const before = await filings();
    const own = await ownRecordRequest(chat.bob, 'please record that the totals are rounded');
    expect(code(own.agreed), JSON.stringify(own.agreed)).toBe('SUPPORT_AGREEMENT_BEFORE_PROPOSAL');
    expect(await filings()).toBe(before);
    const gone = await api(
      w.owner,
      'DELETE',
      `/api/projects/${w.projectId}/knowledge/anyone-files-here`,
    );
    expect(gone.status).toBe(200);
  });
});
