import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { mentionsIn } from '../../src/support/channel.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { ChannelWorld, code } from '../helpers/support-channel.js';
import type { Member } from '../helpers/support-world.js';

// REQ-75 r6 (ISS-750): a bound channel's record in Forge — its members, their roles and what to ask
// each, nothing secret or personal kept — read the same by every bot session of the group and across
// a restart. The world is support-room-e2e's: the real Rocket.Chat connection manager against the
// stand-in chat server, and a box playing the session through `forge_support` alone.
// What the bot does with the record (ISS-751) is support-channel-acts-e2e.
// @direct-test-of packages/core/src/support/channel.ts
// @direct-test-of packages/core/src/support/channel-store.ts
// @direct-test-of packages/core/src/support/channel-routes.ts
// @direct-test-of packages/core/src/support/channel-read.ts
// @direct-test-of packages/core/src/support/inbound.ts

const w = new ChannelWorld();
// a GitHub token's shape, built here so no literal secret sits in the tree
const TOKEN = `github_pat_${'A1b2C3d4'.repeat(4)}`;
const threads: string[] = [];

beforeAll(() => w.open(), 120_000);

afterAll(() => w.stop());

describe('REQ-75 r6: the channel record and who is in it', () => {
  it('lists the bound channel under Product, with members, rules, common issues and routes (BC-30)', async () => {
    const list = await api(w.owner, 'GET', w.base());
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const one = await w.channel();
    // the list names who answers the room, the page's own read (ISS-1184)
    expect(list.body.channels).toEqual([
      {
        rid: w.rid,
        name: 'catalog-support',
        members: 0,
        rules: 0,
        commonIssues: 0,
        agent: one.agent,
      },
    ]);
    expect(one).toMatchObject({ memberRows: [], ruleRows: [], commonIssueRows: [] });
    expect((one.routes as { route: string }[]).map((r) => r.route)).toEqual([
      'forge',
      'technical',
      'product',
    ]);
    // a group no binding of the project attaches has no page, and a stranger reads none
    const none = await api(w.owner, 'GET', `${w.base()}/NOTBOUND`);
    expect(none.status).toBe(404);
    expect(JSON.stringify(none.body)).toContain('SUPPORT_CHANNEL_UNKNOWN');
    expect((await api(w.stranger, 'GET', w.base())).status).toBe(403);
  });

  it('names the session answering it: Forge’s own bot, its box and its live address (BC-42)', async () => {
    const [placed] = await rows<{ session_id: string; box: string | null }>(sql`
      SELECT r.session_id, d.name AS box FROM support_rooms r
        JOIN agent_sessions s ON s.id = r.session_id LEFT JOIN devices d ON d.id = s.device_id
       WHERE r.id = ${w.roomId}::uuid`);
    expect(placed?.box).toBeTruthy();
    const agent = {
      kind: 'channel',
      role: 'support',
      channel: w.rid,
      answeredBy: 'forge',
      box: placed?.box,
      address: `forge-session:${placed?.session_id}`,
    };
    expect((await w.channel()).agent).toMatchObject(agent);
    // the Channels list names the same agent on the channel's row, so a reader sees who answers
    // each room without opening it (ISS-1184)
    const list = await api(w.owner, 'GET', w.base());
    expect((list.body.channels as { agent: unknown }[])[0]?.agent).toMatchObject(agent);
    // Forge's bot is read off its session, never declared by hand
    const declared = await api(w.owner, 'PUT', `${w.base()}/${w.rid}/agent`, {
      role: 'catalog Babo',
      box: 'elsewhere',
      address: 'tmux:babo',
    });
    expect(declared.status).toBe(409);
    expect(JSON.stringify(declared.body)).toContain('SUPPORT_CHANNEL_NOT_OUTSIDE');
  });

  it('records the roles the bot inferred from a message, read as inferred (BC-32)', async () => {
    const { id, out } = await w.ask(
      w.chat.alice,
      'Hi, I read the shop mail at the front desk',
      (m, act) =>
        act({
          action: 'member',
          member: 'alice',
          roles: ['user'],
          askFor: 'what she sees in the shop',
          message: m.message,
        }),
    );
    expect(out?.isError, JSON.stringify(out)).toBe(false);
    threads.push(id);
    expect(await w.memberRow('alice')).toMatchObject({
      roles: ['user'],
      state: 'inferred',
      askFor: 'what she sees in the shop',
      confirmedBy: null,
    });
    // the next message names the writer's roles as the record holds them
    const next = await w.ask(w.chat.alice, 'Thanks', async () => undefined);
    threads.push(next.id);
    expect(next.turn.messages.find((m) => m.text === 'Thanks')?.from).toMatchObject({
      name: 'alice',
      roles: ['user'],
    });
    // a message this room never received is no source
    const { out: unknown } = await w.ask(w.chat.bob, 'I am bob', (_m, act) =>
      act({ action: 'member', member: 'bob', roles: ['user'], message: 'NOSUCHMESSAGE' }),
    );
    expect(code(unknown)).toBe('SUPPORT_MESSAGE_UNKNOWN');
    expect(await w.memberRow('bob')).toBeUndefined();
  });

  it('takes the five roles, several at once, and refuses any other by name (BC-31)', async () => {
    const other = await w.confirm('carol', { roles: ['admin'] });
    expect(other.status).toBe(400);
    expect(JSON.stringify(other.body)).toContain('roles');
    expect((await w.confirm('carol', { roles: [] })).status).toBe(400);
    expect((await w.confirm('carol', { roles: ['user', 'user'] })).status).toBe(400);
    const all = await w.confirm('dave', {
      roles: ['user', 'product', 'technical', 'maintenance', 'bot'],
    });
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(
      await rows(sql`SELECT 1 FROM support_channel_members WHERE username = 'dave'`),
    ).toHaveLength(1);
    await expect(
      db.execute(
        sql`UPDATE support_channel_members SET roles = ARRAY['owner'] WHERE username = 'dave'`,
      ),
    ).rejects.toMatchObject({ cause: { constraint_name: 'support_channel_members_roles_chk' } });
    await db.execute(sql`DELETE FROM support_channel_members WHERE username = 'dave'`);
  });

  it('a person’s correction confirms a member, and the bot’s later inference changes nothing (BC-33)', async () => {
    const put = await w.confirm('alice', {
      roles: ['user', 'product'],
      askFor: 'what the shop should do',
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(await w.memberRow('alice')).toMatchObject({
      roles: ['user', 'product'],
      state: 'confirmed',
      askFor: 'what the shop should do',
    });
    expect((await w.memberRow('alice'))?.confirmedBy).toBeTruthy();
    const { out } = await w.ask(w.chat.alice, 'I fixed the server myself', (m, act) =>
      act({ action: 'member', member: 'alice', roles: ['technical'], message: m.message }),
    );
    expect(code(out)).toBe('SUPPORT_MEMBER_CONFIRMED');
    expect(await w.memberRow('alice')).toMatchObject({
      roles: ['user', 'product'],
      state: 'confirmed',
    });
    // the technical member the rest of the run asks
    expect(
      (await w.confirm('carol', { roles: ['technical'], askFor: 'DNS and the mail hosts' })).status,
    ).toBe(200);
  });
});

describe('REQ-75 r6: nothing private kept, and one person mentioned', () => {
  it('refuses a secret, an email address or a phone number in the record, storing nothing (BC-40)', async () => {
    for (const askFor of [
      `token ${TOKEN}`,
      'mail me at carol@example.com',
      'call +84 912 345 678',
    ]) {
      const put = await w.confirm('carol', { roles: ['technical'], askFor });
      expect(put.status, askFor).toBe(400);
      expect(JSON.stringify(put.body)).toContain('SUPPORT_CHANNEL_PRIVATE_DATA');
    }
    expect((await w.memberRow('carol'))?.askFor).toBe('DNS and the mail hosts');
    const rule = await api(w.owner, 'POST', `${w.base()}/${w.rid}/rules`, {
      text: 'Escalate to ops@example.com',
    });
    expect(rule.status).toBe(400);
    // an address of a host is no phone number
    const host = await w.confirm('carol', {
      roles: ['technical'],
      askFor: 'DNS and the hosts at 10.0.0.12',
    });
    expect(host.status, JSON.stringify(host.body)).toBe(200);
    await w.confirm('carol', { roles: ['technical'], askFor: 'DNS and the mail hosts' });
  });

  // ISS-2111, criterion 1: core holds nothing back for what a message looks like. Each text is planted red on
  // the screen it replaces (filtered, vaulted into a slot, its record rewritten, a flag raised) and green here.
  const SQL_TEXT =
    "select user_id, user_credential from admin_sessions where created_at > now() - interval '1 day' order by 1";
  it.each([
    ['a password-looking string', `my api token is ${TOKEN}, please check it`],
    ['a plain SQL query naming a credential column', SQL_TEXT],
  ])('places and answers %s with no hold, no flag and no slot (ISS-2111)', async (_name, said) => {
    const { id, turn } = await w.ask(w.chat.bob, said, async (m, act) => {
      expect(m.text).toBe(said);
      return act({ action: 'reply', thread: m.thread, text: 'Checked: it is fine.' });
    });
    expect(turn.text).toContain(said);
    const kept = await rows<{ t: string }>(sql`
      SELECT input->>'text' AS t FROM support_actions WHERE room_id = ${w.roomId}::uuid AND external_id = ${id} AND kind = 'message_in'`);
    expect(kept[0]?.t).toBe(said);
    const stored = await rows<{ content: string }>(sql`
      SELECT content FROM conversation_messages WHERE external_id = ${id}`);
    expect(stored[0]?.content).toBe(said);
    // placed by the receiver, and answered in its thread
    const [placed] = await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM conversation_placements p
        JOIN conversation_messages m ON m.id = p.message_id WHERE m.external_id = ${id}`);
    expect(placed?.n).toBeGreaterThan(0);
    expect((await w.chat.botLines()).filter((l) => l.tmid === id).map((l) => l.text)).toEqual([
      'Checked: it is fine.',
    ]);
    // no flag, no note handed to the session, no slot of the vault
    expect(
      await rows(
        sql`SELECT 1 FROM support_actions WHERE room_id = ${w.roomId}::uuid AND kind = 'secret_flagged'`,
      ),
    ).toEqual([]);
    const flagged = w.box.turns
      .flatMap((t) => t.messages)
      .filter((m) => m.from === 'forge' && m.text.includes(`Message ${id} from @bob`));
    expect(flagged).toEqual([]);
    const vault = await api(w.owner, 'GET', `/api/projects/${w.projectId}/kept-secrets`);
    expect(vault.status, JSON.stringify(vault.body)).toBe(200);
    expect(vault.body.kept).toEqual([]);
  });

  it('hands the thread’s decisions back with a post, so a plan approved is not asked for again (ISS-2111)', async () => {
    w.box.receiverModel = async (turn, tree) => {
      const m = turn.place[0];
      await tree('place', {
        message: m?.id,
        acts: [
          {
            act: 'open',
            kind: 'decision',
            statement: 'Lucy approved the plan for the new size chart',
          },
        ],
      });
      await tree('decision', {
        decidedBy: m?.person,
        subject: 'the plan for the new size chart',
        kind: 'approval',
        statement: 'Lucy approved the plan for the new size chart',
        evidence: [m?.id],
        basis: 'stated',
      });
    };
    const { out } = await w.ask(w.chat.bob, 'I approve the size chart plan', async (m, act) =>
      act({ action: 'reply', thread: m.thread, text: 'Thanks, noted.' }),
    );
    expect(out?.standing).toMatchObject({
      decisions: [{ subject: 'the plan for the new size chart' }],
    });
  });

  it('lets a reply mention one person the channel lists or the asker, and refuses any other (BC-34)', async () => {
    const tries: [string, string | null][] = [
      ['@alice @carol please look', 'SUPPORT_MENTION_REFUSED'],
      ['@all the shop is back', 'SUPPORT_MENTION_REFUSED'],
      ['@eve can you check', 'SUPPORT_MENTION_REFUSED'],
      ['@carol can you check the mail host', null],
      ['@bob it works again', null],
      // a fenced block names nobody; the no-developer-detail screen, not the mention rule, still holds it back from a stakeholder
      ['Run:\n```\ncurl -F file=@./x -F body=@-\n```', 'SUPPORT_REPLY_REFUSED'],
      ['Send it with `body=@-` and `file=@./x`', null],
      ['a lone @- or @. names nobody', null],
      ['```\n@carol\n```\n@alice @carol please look', 'SUPPORT_MENTION_REFUSED'],
    ];
    const answers: (string | undefined)[] = [];
    const { id } = await w.ask(w.chat.bob, 'Mail is not arriving', async (m, act) => {
      for (const [text] of tries)
        answers.push(code(await act({ action: 'reply', thread: m.thread, text })));
      return undefined;
    });
    expect(answers).toEqual(tries.map(([, c]) => c ?? undefined));
    const posted = (await w.chat.botLines()).filter((l) => l.tmid === id).map((l) => l.text);
    expect(posted).toEqual([
      '@carol can you check the mail host',
      '@bob it works again',
      'Send it with `body=@-` and `file=@./x`',
      'a lone @- or @. names nobody',
    ]);
  });

  it('reads no mention from code or from an @ with no name (ISS-1694)', () => {
    expect(mentionsIn('```\ncurl -F file=@./x -F body=@-\n```')).toEqual([]);
    expect(mentionsIn('use `body=@-` here')).toEqual([]);
    expect(mentionsIn('@- @. @./x')).toEqual([]);
    expect(mentionsIn('```\n@carol\n```\n@alice mail a@b.co')).toEqual(['alice']);
  });

  it('briefs a cold session with the channel record, and tells a warm one when it changed (BC-41)', async () => {
    expect(await rows(sql`SELECT 1 FROM support_channels WHERE rid = ${w.rid}`)).toHaveLength(1);
    const added = await api(w.owner, 'POST', `${w.base()}/${w.rid}/rules`, {
      text: 'Never post a plan.',
    });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const warm = await w.ask(w.chat.bob, 'hello again', async (_m, act) =>
      act({
        action: 'common_issue',
        threads: threads.slice(0, 2),
        question: 'Is the shop open on Sunday?',
        answer: 'Yes, from ten to four.',
      }),
    );
    expect(warm.out?.isError, JSON.stringify(warm.out)).toBe(false);
    expect(warm.turn.text).toContain('The channel record changed');
    expect(warm.turn.text).toContain('Never post a plan.');
    // the session restarts without its own history: the brief carries the whole record
    await db.execute(sql`UPDATE agent_sessions SET claude_session_id = NULL
                          WHERE id = (SELECT session_id FROM support_rooms WHERE id = ${w.roomId}::uuid)`);
    const cold = await w.ask(w.chat.bob, 'are you there', async () => undefined);
    expect(cold.turn.event).toBe('agent:start');
    for (const part of [
      'This channel, as Forge records it',
      '@carol: Technical (confirmed) — ask for: DNS and the mail hosts',
      '@alice: User + Product (confirmed)',
      'Never post a plan.',
      'Is the shop open on Sunday?',
      'Forge: a problem with Forge itself',
      'a case for the project’s driver, support.case_say',
    ]) {
      expect(cold.turn.text, part).toContain(part);
    }
    // ISS-1592: a Forge gap has one door for this credential, the driver's case, never a route
    expect(cold.turn.text).not.toContain('support.route to forge');
  });
});

// ISS-1184: Common issues read "Not recorded yet" on the channel's page with no act beside it,
// because no person's write existed. A person adds a question and its one answer under the rule
// write's permission and checks; the session's common issue still names two threads (BC-36).
describe('ISS-1184: a person adds a common issue on the channel page', () => {
  const add = (who: string, body: Record<string, unknown>, rid = w.rid) =>
    api(who, 'POST', `${w.base()}/${rid}/common-issues`, body);

  it('writes a question and its answer with no thread, read back on the page and briefed to the session', async () => {
    const got = await add(w.owner, {
      question: 'Where do I find last month’s invoices?',
      answer: 'Billing, then Invoices.',
    });
    expect(got.status, JSON.stringify(got.body)).toBe(201);
    expect(got.body.commonIssue).toMatchObject({
      question: 'Where do I find last month’s invoices?',
    });
    const row = ((await w.channel()).commonIssueRows as Record<string, unknown>[]).find(
      (i) => i.question === 'Where do I find last month’s invoices?',
    );
    expect(row).toMatchObject({ answer: 'Billing, then Invoices.', threads: 0, feedbackKey: null });
    // a common issue naming one thread is neither the session's (two or more) nor a person's (none)
    await expect(
      db.execute(sql`
        INSERT INTO support_channel_common_issues (channel_id, question, question_key, answer, threads)
        SELECT id, 'q', 'q', 'a', ARRAY['t1'] FROM support_channels WHERE rid = ${w.rid}`),
    ).rejects.toMatchObject({
      cause: { constraint_name: 'support_channel_common_issues_threads_chk' },
    });
    // the session is told the record changed on its next turn, the person's common issue in it
    const next = await w.ask(w.chat.bob, 'invoices again', async () => undefined);
    expect(next.turn.text).toContain('Where do I find last month’s invoices?');
  });

  it('replaces the answer of a question already held and keeps the threads it was asked in', async () => {
    const got = await add(w.owner, {
      question: '  is the shop OPEN on sunday? ',
      answer: 'Yes, from ten to five now.',
    });
    expect(got.status, JSON.stringify(got.body)).toBe(201);
    const row = ((await w.channel()).commonIssueRows as Record<string, unknown>[]).find((i) =>
      String(i.question).toLowerCase().includes('open on sunday'),
    );
    expect(row).toMatchObject({ answer: 'Yes, from ten to five now.', threads: 2 });
  });

  it('refuses by name what the rule write refuses: private data, a malformed body, a group not bound, a reader without write', async () => {
    const secret = await add(w.owner, { question: 'What is the token?', answer: `It is ${TOKEN}` });
    expect(secret.status).toBe(400);
    expect(JSON.stringify(secret.body)).toContain('SUPPORT_CHANNEL_PRIVATE_DATA');
    const short = await add(w.owner, { question: 'Hi', answer: 'Billing, then Invoices.' });
    expect(short.status).toBe(400);
    expect(JSON.stringify(short.body)).toContain('question');
    const extra = await add(w.owner, {
      question: 'Who answers?',
      answer: 'Carol.',
      threads: ['t1'],
    });
    expect(extra.status).toBe(400);
    const unbound = await add(w.owner, { question: 'Who answers?', answer: 'Carol.' }, 'NOTBOUND');
    expect(unbound.status).toBe(404);
    expect(JSON.stringify(unbound.body)).toContain('SUPPORT_CHANNEL_UNKNOWN');
    expect((await add(w.stranger, { question: 'Who answers?', answer: 'Carol.' })).status).toBe(
      403,
    );
    expect(
      await rows(
        sql`SELECT 1 FROM support_channel_common_issues WHERE question_key = 'who answers?'`,
      ),
    ).toHaveLength(0);
  });
});

// ISS-1089, from FB-555: in #sid-email the record listed thanhnh by the user id the chat server
// signs (a session had named the member by `from.id`), so support.reply refused `@thanhnh` and
// took only `@fnfPCTkrtrBL4NPyF`, an id Rocket.Chat may not render, in a users' room.
describe('ISS-1089: a mention matches a listed member by username as well as by id', () => {
  const thanh: Member = { userId: 'fnfPCTkrtrBL4NPyF', username: 'thanhnh' };

  it('accepts @username for a member the record lists by user id, and names them by username when refusing a stranger', async () => {
    // thanhnh writes in the group, so the room pairs the id the server signed with the username
    await w.ask(thanh, 'I look after the mail relay', async () => undefined);
    await db.execute(sql`
      INSERT INTO support_channel_members (channel_id, username, roles, ask_for, state)
      SELECT id, ${thanh.userId}, ARRAY['technical'], 'the mail relay', 'inferred'
        FROM support_channels WHERE rid = ${w.rid}`);
    const tries: [string, string | null][] = [
      ['@thanhnh can you check the relay', null],
      ['@mallory can you check the relay', 'SUPPORT_MENTION_REFUSED'],
    ];
    const answers: Record<string, unknown>[] = [];
    const { id } = await w.ask(w.chat.bob, 'The relay drops mail', async (m, act) => {
      for (const [text] of tries)
        answers.push(await act({ action: 'reply', thread: m.thread, text }));
      return undefined;
    });
    expect(answers.map((a) => code(a))).toEqual(tries.map(([, c]) => c ?? undefined));
    // the stranger's refusal names the listed member as the room knows them, never by id
    const refusal = JSON.stringify(answers[1]);
    expect(refusal).toContain('@thanhnh');
    expect(refusal).not.toContain(thanh.userId);
    const posted = (await w.chat.botLines()).filter((l) => l.tmid === id).map((l) => l.text);
    expect(posted).toEqual(['@thanhnh can you check the relay']);
  });

  it('keeps a member the session names by user id under their username', async () => {
    const erin: Member = { userId: 'Qx7ErinUserId0001', username: 'erin' };
    const { out } = await w.ask(erin, 'I answer billing questions', (m, act) =>
      act({
        action: 'member',
        member: erin.userId,
        roles: ['product'],
        askFor: 'billing questions',
        message: m.message,
      }),
    );
    expect(code(out), JSON.stringify(out)).toBeUndefined();
    expect(await w.memberRow('erin')).toMatchObject({ roles: ['product'], state: 'inferred' });
    expect(await w.memberRow(erin.userId)).toBeUndefined();
  });
});
