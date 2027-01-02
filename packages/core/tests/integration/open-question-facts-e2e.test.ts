// Core posts no open question from a timer; the master reads each with its facts.
// Planted: duplicates, a thread-answered one, a criterion, a fresh decision.
// @direct-test-of packages/core/src/questions/open-facts.ts
// @direct-test-of packages/core/src/questions/read.ts
// @direct-test-of packages/core/src/questions/answered-on-record.ts
// @direct-test-of packages/core/src/questions/owed-to-person.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { personQuestionsLine } from '../../src/masters/owed-stale.js';
import { questionsOwedToPerson } from '../../src/questions/owed-to-person.js';
import { coreTimers } from '../../src/timer-registry.js';
import { createTestIssue, createTestProject, createTestUser, rows } from '../helpers/factories.js';

// biome-ignore format: the planted Vietnamese stays on the one line the language directive covers
const VI = { ask: 'Anh Chương tạo project GitLab sidcorp-it/catalog-workspace được không?', wait: (q: string) => `Vẫn chờ anh Chương tạo project GitLab sidcorp-it/catalog-workspace (câu ${q}), không hỏi lại`, why: 'đã hỏi trong nhóm ngày 2026-12-27; project chưa có' }; // i18n-allow: catalog-fe ISS-58's decision 85965e08 (FB-1913), its needs_info word left out

let projectId = '';
let issueId = '';
let closedIssueId = '';
const ids: Record<string, string> = {};

async function plant(
  key: string,
  prompt: string,
  o: {
    hoursAgo: number;
    blocker?: 'human' | 'master_or_peer';
    askedOf?: string | null;
    onIssue?: boolean | string;
    tmid?: string;
    project?: string;
    answeredHoursAgo?: number;
    needed?: string;
  },
) {
  const id = randomUUID();
  ids[key] = id;
  const step = JSON.stringify([
    {
      round: 1,
      prompt,
      askedAt: new Date(Date.now() - o.hoursAgo * 3_600_000).toISOString(),
      answerShape: 'free_text',
      needed: o.needed ?? 'a decision',
      ...(o.answeredHoursAgo === undefined
        ? {}
        : {
            answeredAt: new Date(Date.now() - o.answeredHoursAgo * 3_600_000).toISOString(),
            answerText: 'yes',
          }),
    },
  ]);
  const issue = typeof o.onIssue === 'string' ? o.onIssue : o.onIssue ? issueId : null;
  const at = o.answeredHoursAgo ?? o.hoursAgo;
  await rows(sql`INSERT INTO agent_questions
    (id, project_id, issue_id, status, blocker_kind, asked_of_user_id, decider_thread_rid, decider_thread_tmid, steps, created_at, updated_at)
    VALUES (${id}, ${o.project ?? projectId}, ${issue}, ${o.answeredHoursAgo === undefined ? 'open' : 'answered'}, ${o.blocker ?? 'human'},
            ${o.askedOf ?? null}, ${o.tmid ? 'rid-1' : null}, ${o.tmid ?? null}, ${step}::jsonb,
            now() - make_interval(hours => ${o.hoursAgo}), now() - make_interval(hours => ${at}))
    RETURNING id`);
}

async function decide(
  issue: string,
  fields: Array<{ key: string; value: string }>,
  hoursAgo: number,
) {
  await rows(sql`INSERT INTO activity_log (issue_id, actor_type, actor_id, actor_agency, action, payload, created_at)
    VALUES (${issue}, 'user', ${randomUUID()}, 'agent', 'record.decision', ${JSON.stringify({ fields })}::jsonb,
            now() - make_interval(hours => ${hoursAgo}))
    RETURNING id`);
}

beforeAll(async () => {
  const owner = await createTestUser();
  projectId = (await createTestProject(owner.id)).id;
  issueId = (
    await createTestIssue(projectId, owner.id, 1, { status: 'open', createdAt: new Date() })
  ).id;
  await plant('cfA', 'CF purge token: owner creates 2026-12-24', {
    hoursAgo: 30,
    blocker: 'human',
    askedOf: owner.id,
  });
  await plant('cfB', 'CF  purge token: owner creates 2026-12-24 ', {
    hoursAgo: 29,
    blocker: 'human',
    askedOf: owner.id,
  });
  await plant('urgent', 'Keep urgentOnly on the release check?', {
    hoursAgo: 6,
    blocker: 'human',
    askedOf: owner.id,
    tmid: 'tmid-1',
  });
  await plant('criterion', 'Criterion 3: the export lists drafts', {
    hoursAgo: 5,
    blocker: 'master_or_peer',
    onIssue: true,
  });
  await plant('fresh', 'May the 0.54.0 release go to production?', {
    hoursAgo: 1,
    blocker: 'human',
    askedOf: owner.id,
  });
  await plant('note', 'Internal note: rebuilt the iPhone cache, nothing to decide.', {
    hoursAgo: 3,
    blocker: 'human',
    askedOf: owner.id,
  });
  // sidpeak fac4ce69's shape: the question stands in `needed` alone (ISS-2432 c1, c13)
  await plant('neededAsk', 'Logins 43 and 54 on the shared store account', {
    hoursAgo: 2,
    blocker: 'human',
    askedOf: owner.id,
    needed: 'Tuyền: block logins 43 and 54, or keep them?', // i18n-allow: the decider's name as the live question wrote it
  });
  await plant('cfDone', 'CF purge token: owner creates 2026-12-24', {
    hoursAgo: 28,
    answeredHoursAgo: 20,
  });
  await plant('urgentOnIssue', 'Drop urgentOnly from the release check?', {
    hoursAgo: 6,
    askedOf: owner.id,
    onIssue: true,
  });
  await decide(
    issueId,
    [
      { key: 'decision', value: 'urgentOnly removed from the release check' },
      {
        key: 'why',
        value: `the owner agreed in chat; this answers question ${ids.urgentOnIssue?.slice(0, 8)}`,
      },
      { key: 'answers', value: String(ids.urgentOnIssue?.slice(0, 8)) },
    ],
    2,
  );
  await plant('held', 'Which mail host does the owner want?', {
    hoursAgo: 4,
    askedOf: owner.id,
    onIssue: true,
  });
  await decide(
    issueId,
    [
      { key: 'decision', value: `hold until the owner answers ${ids.held?.slice(0, 8)}` },
      { key: 'why', value: 'asked in chat; no answer yet' },
      { key: 'until', value: 'the owner answers' },
    ],
    3,
  );
  // ISS-2395 c17, ISS-2283 c140 (FB-1913, catalog-fe ISS-58): a decision restating the wait, in any language, answers nothing
  await plant('gitlabWait', 'Will the owner create GitLab project sidcorp-it/catalog-workspace?', {
    hoursAgo: 7,
    askedOf: owner.id,
    onIssue: true,
  });
  await decide(
    issueId,
    [
      {
        key: 'decision',
        value: `ISS-1 stays needs_info waiting on the owner to create GitLab project sidcorp-it/catalog-workspace (question ${ids.gitlabWait?.slice(0, 8)}); do not ask again`,
      },
      { key: 'why', value: 'asked in chat on 2026-12-31; the project does not exist yet' },
    ],
    2,
  );
  await plant('gitlabVi', VI.ask, {
    hoursAgo: 7,
    askedOf: owner.id,
    onIssue: true,
  });
  await decide(
    issueId,
    [
      {
        key: 'decision',
        value: VI.wait(String(ids.gitlabVi?.slice(0, 8))),
      },
      { key: 'why', value: VI.why },
    ],
    2,
  );
  await plant('scheduled', 'Does the BA keep the export column for the monthly report?', {
    hoursAgo: 7,
    askedOf: owner.id,
    onIssue: true,
  });
  await decide(
    issueId,
    [
      {
        key: 'decision',
        value: `Ask tuyendtb question ${ids.scheduled?.slice(0, 8)} at Monday's review, with the two column layouts`,
      },
      { key: 'why', value: 'she reads the review thread on Mondays; asking now would be missed' },
    ],
    2,
  );
  closedIssueId = (
    await createTestIssue(projectId, owner.id, 2, { status: 'dropped', createdAt: new Date() })
  ).id;
  await plant('onClosed', 'Keep the old export column?', {
    hoursAgo: 8,
    askedOf: owner.id,
    onIssue: closedIssueId,
  });
  await plant('freshOld', 'May the 0.54.0 release go to production?', {
    hoursAgo: 12,
    answeredHoursAgo: 10,
  });
});

describe('the master reads the open questions as facts; core posts none', () => {
  it('no timer posts a question to a room', () => {
    expect(coreTimers().map((t) => t.name)).not.toContain('venue-redelivery');
  });

  it('the duplicate pair names the older one; the criterion is no owner decision; a fresh one stands alone', async () => {
    const { questionFactsOf } = await import('../../src/questions/open-facts.js');
    const facts = await questionFactsOf(projectId, Object.values(ids));
    expect(facts.get(ids.cfA as string)).toMatchObject({
      duplicateOf: null,
      ageHours: 30,
      owedBy: 'person',
    });
    expect(facts.get(ids.cfB as string)).toMatchObject({ duplicateOf: ids.cfA });
    expect(facts.get(ids.criterion as string)).toMatchObject({
      owedBy: 'master_or_peer',
      namedDecider: false,
      onIssue: true,
    });
    expect(facts.get(ids.fresh as string)).toMatchObject({
      duplicateOf: null,
      ageHours: 1,
      namedDecider: true,
      heardSince: null,
    });
    expect(facts.get(ids.urgent as string)).toMatchObject({ heardSince: 0 });
  });

  it('a question the record already answers is stale and put to nobody; a hold and an answer older than the ask are no answer (ISS-2395 c2)', async () => {
    const { questionFactsOf } = await import('../../src/questions/open-facts.js');
    const facts = await questionFactsOf(projectId, Object.values(ids));
    expect(facts.get(ids.cfA as string)?.answeredOnRecord).toMatchObject({
      by: 'question',
      ref: ids.cfDone,
    });
    expect(facts.get(ids.cfB as string)?.answeredOnRecord).toMatchObject({
      by: 'question',
      ref: ids.cfDone,
    });
    expect(facts.get(ids.urgentOnIssue as string)?.answeredOnRecord).toMatchObject({
      by: 'decision',
    });
    expect(facts.get(ids.onClosed as string)?.answeredOnRecord).toMatchObject({
      by: 'issue',
      ref: 'ISS-2',
    });
    expect(facts.get(ids.held as string)?.answeredOnRecord, 'a hold is no answer').toBeNull();
    expect(
      facts.get(ids.gitlabWait as string)?.answeredOnRecord,
      'a decision restating the wait is no answer',
    ).toBeNull();
    expect(
      facts.get(ids.scheduled as string)?.answeredOnRecord,
      'a decision scheduling the ask is no answer (ISS-2283 c146, FB-1933)',
    ).toBeNull();
    expect(
      facts.get(ids.gitlabVi as string)?.answeredOnRecord,
      'a decision naming the question in Vietnamese, with no `until` and no `answers`, is no answer (ISS-2283 c140)',
    ).toBeNull();
    expect(
      facts.get(ids.fresh as string)?.answeredOnRecord,
      'answered before it was asked',
    ).toBeNull();

    const line = personQuestionsLine(await questionsOwedToPerson(projectId));
    const staleAt = line.search(/ \d+ open questions? (?:is|are) stale/);
    expect(staleAt).toBeGreaterThan(-1);
    const [toAsk, stale] = [line.slice(0, staleAt), line.slice(staleAt)];
    expect(stale).toContain(`${ids.cfA} (`);
    expect(stale).toContain(`${ids.urgentOnIssue} (`);
    expect(stale).toContain(`${ids.onClosed} (`);
    expect(stale).toContain('put none of them to anyone');
    for (const k of ['cfA', 'cfB', 'urgentOnIssue', 'onClosed'])
      expect(toAsk).not.toContain(ids[k] as string);
    expect(toAsk).toContain(`${ids.fresh} (`);
    expect(toAsk).toContain(`${ids.held} (`);
    expect(toAsk, 'held on its person, never stale').toContain(`${ids.gitlabWait} (`);
    expect(toAsk, 'held on its person, never stale').toContain(`${ids.gitlabVi} (`);
    expect(
      toAsk,
      'a decision scheduling the ask answers nothing (ISS-2283 c146, FB-1933)',
    ).toContain(`${ids.scheduled} (`);
    expect(stale).not.toContain(ids.scheduled as string);
    expect(line).not.toContain(ids.criterion as string);
    expect(toAsk, 'an internal note is put to nobody (ISS-2432 c1)').not.toContain(
      ids.note as string,
    );
    expect(stale).toMatch(
      new RegExp(
        `offers? no choice and asks? nothing, not for the owner as it stands \\(${ids.note} \\(`,
      ),
    );
    expect(facts.get(ids.note as string)?.notAnAsk).toBe(true);
    expect(facts.get(ids.fresh as string)?.notAnAsk).toBe(false);
    expect(facts.get(ids.neededAsk as string)?.notAnAsk, 'its question is in `needed`').toBe(false);
    expect(toAsk).toContain(`${ids.neededAsk} (`);
    expect(stale, 'never listed to void as a note').not.toContain(ids.neededAsk as string);
  });
});

describe('the gwork iPhone agreement case (ISS-2395 c3, c4)', () => {
  const gw: Record<string, string> = {};

  beforeAll(async () => {
    const owner = await createTestUser();
    gw.project = (await createTestProject(owner.id)).id;
    const app = (seq: number) =>
      createTestIssue(gw.project as string, owner.id, seq, {
        status: 'open',
        createdAt: new Date(),
      });
    const agreement = (await app(41)).id;
    const pricing = (await app(42)).id;
    const one = { project: gw.project, askedOf: owner.id, tmid: 'th-iphone' };
    await plant('q1', 'May the iPhone app go out to the App Store?', {
      ...one,
      hoursAgo: 20,
      onIssue: agreement,
    });
    await plant('q2', 'Asked in chat about ISS-41: is the iPhone build agreed for release?', {
      project: gw.project,
      askedOf: owner.id,
      hoursAgo: 5,
    });
    await plant('price', 'Which price should the iPhone app carry?', {
      ...one,
      hoursAgo: 18,
      onIssue: pricing,
    });
    Object.assign(gw, { q1: ids.q1, q2: ids.q2, price: ids.price });
    const [room] = await rows<{ id: string }>(sql`
      WITH c AS (
        INSERT INTO integration_connections (owner_type, owner_id, provider, active)
        VALUES ('user', ${owner.id}, 'rocketchat', true) RETURNING id
      ), b AS (
        INSERT INTO integration_bindings (connection_id, project_id, provider, role, active, config)
        SELECT c.id, ${gw.project}::uuid, 'rocketchat', 'service', true, '{"provider":"rocketchat"}'::jsonb FROM c
        RETURNING id, connection_id
      )
      INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, principal_user_id)
      SELECT ${gw.project}::uuid, b.id, b.connection_id, 'gw-room', ${owner.id}::uuid FROM b RETURNING id`);
    for (const [message, of, hoursAgo] of [
      ['7f13b617', gw.q1, 19],
      ['abedeb45', gw.q2, 4],
    ] as const) {
      await rows(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, output, external_id, created_at)
        VALUES (${room?.id}::uuid, ${gw.project}::uuid, ${message}, 'routed', 'session', 'master_post',
                ${JSON.stringify({ text: 'Anh duyệt cho app iPhone lên App Store nhé?', voice: 'master' })}::jsonb, '{}'::jsonb,
                ${message}, now() - make_interval(hours => ${hoursAgo})),
               (${room?.id}::uuid, ${gw.project}::uuid, ${message}, 'routed', 'core', 'question_asked',
                ${JSON.stringify({ of })}::jsonb, ${JSON.stringify({ messageId: message })}::jsonb,
                ${`question-asked:${of}:${message}`}, now() - make_interval(hours => ${hoursAgo}))
        RETURNING id`);
    }
  });

  const snapshot = () =>
    rows<{ id: string; status: string; steps: unknown; updated_at: string }>(
      sql`SELECT id, status, steps, updated_at::text FROM agent_questions WHERE project_id = ${gw.project}::uuid ORDER BY id`,
    );
  const actions = async () =>
    (
      await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM support_actions WHERE project_id = ${gw.project}::uuid`,
      )
    )[0]?.n;

  it('two differently worded questions with no shared thread and two chat posts read as one pending decision, all linked to the original', async () => {
    const before = { questions: await snapshot(), actions: await actions() };
    const owed = await questionsOwedToPerson(gw.project as string);
    const of = (id?: string) => owed.find((q) => q.id === id)?.facts;
    expect(of(gw.q2)?.duplicateOf).toBe(gw.q1);
    expect(of(gw.q1)?.repeatedBy).toEqual([gw.q2]);
    expect(of(gw.q1)?.posts.map((p) => p.messageId)).toEqual(['7f13b617']);
    expect(of(gw.q2)?.posts.map((p) => p.messageId)).toEqual(['abedeb45']);
    const line = personQuestionsLine(owed);
    expect(line).toContain(`1 open question was already put to its person (${gw.q1} (`);
    expect(line).toContain(`the same matter as ${gw.q2}, one ask`);
    expect(line).toContain('put in chat by 2 posts (7f13b617, abedeb45), one ask');
    expect(line).not.toContain(`${gw.q2} (`);

    // a separate decision about the same app, in the same thread, stays its own
    expect(of(gw.price)?.duplicateOf).toBeNull();
    expect(of(gw.q1)?.repeatedBy).not.toContain(gw.price);
    expect(line).toContain(`no post has put it to them (${gw.price} (`);
    // the link records no answer and closes neither question
    expect(await snapshot()).toEqual(before.questions);
    expect(await actions()).toBe(before.actions);
    expect((await snapshot()).every((q) => q.status === 'open')).toBe(true);
    expect(JSON.stringify(await snapshot())).not.toContain('answeredAt');
  });
});
