// @direct-test-of packages/core/src/conversations/tree-ask-question.ts
// @direct-test-of packages/core/src/conversations/tree-ledgers.ts
// @direct-test-of packages/core/src/questions/open-facts.ts
// ISS-2400 c5 (FB-1491): an asked question reads as asked; a second ask of it, anyone, any room, is refused.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { personQuestionsLine } from '../../src/masters/owed-stale.js';
import { questionsOwedToPerson } from '../../src/questions/index.js';
import {
  call,
  code,
  detail,
  room,
  type TreeWorld,
  treeWorld,
} from '../helpers/conversation-tree-world.js';
import { closeWorld, type Doc } from '../helpers/ecosystem-world.js';

let w: TreeWorld;

beforeAll(async () => {
  w = await treeWorld();
}, 120_000);

afterAll(closeWorld);

describe('an ask naming the open question it puts (ISS-2400 c5, FB-1491)', () => {
  const openQuestion = async (projectId: string) => {
    const steps = [
      {
        round: 1,
        prompt: 'Which courier for returns?',
        askedAt: new Date().toISOString(),
        answerShape: 'free_text',
        needed: 'x',
      },
    ];
    const [q] = (await db.execute(
      sql`INSERT INTO agent_questions (id, project_id, status, blocker_kind, steps)
          VALUES (gen_random_uuid(), ${projectId}::uuid, 'open', 'human', ${JSON.stringify(steps)}::jsonb) RETURNING id`,
    )) as unknown as { id: string }[];
    return String(q?.id);
  };
  const askOf = (conv: string, person: string, question: string, subject: string) =>
    call(w.ownerTok, 'POST', room(conv, '/asks'), {
      person,
      subject,
      statement: 'Asking which courier handles the returns',
      question,
      opensPoint: true,
    });

  it('shows who was asked, where and when, and refuses the question to anyone else while the ask stands', async () => {
    const q = await openQuestion(w.project);
    const first = await askOf(w.groupA, w.memberId, q, 'Courier for returns, by member');
    expect(first.status, detail(first)).toBe(201);
    expect(first.body.question).toBe(q);
    const brief = personQuestionsLine(await questionsOwedToPerson(w.project));
    expect(brief).toMatch(
      new RegExp(`${q} \\(0 h open, asked of Member \\d{4}-\\d\\d-\\d\\dT[^ ]+ in thread `),
    );
    expect(brief).toContain(`held by ask ${first.body.id}`);
    const read = await call(w.ownerTok, 'GET', `/api/questions/${q}`);
    expect(read.status, detail(read)).toBe(200);
    expect((read.body.facts as Doc).asked).toMatchObject({ to: 'Member', ask: first.body.id });
    const listed = await call(
      w.ownerTok,
      'GET',
      `/api/questions?projectId=${w.project}&status=open`,
    );
    const row = (listed.body.questions as Doc[]).find((x) => x.id === q);
    expect((row?.facts as Doc | undefined)?.asked).toMatchObject({
      to: 'Member',
      ask: first.body.id,
    });
    const second = await askOf(w.groupB, w.ownerId, q, 'Returns courier, by owner');
    expect([second.status, code(second)]).toEqual([409, 'TREE_ASK_OUTSTANDING']);
    expect(detail(second)).toContain(String(first.body.id));
    expect(detail(second)).toMatch(
      /already put to Member: ask [^,]+, reserved at \d{4}-\d\d-\d\dT/,
    );
    await call(w.ownerTok, 'POST', room(w.groupA, `/asks/${first.body.id}/settle`), {
      state: 'withdrawn',
    });
    const again = await askOf(w.groupB, w.ownerId, q, 'Returns courier, by owner');
    expect(again.status, detail(again)).toBe(201);
  });

  it("refuses a question that is no open question of the ask's project, by name", async () => {
    const other = await openQuestion(w.otherProject);
    const r = await askOf(w.groupA, w.memberId, other, 'Another project question');
    expect([r.status, code(r)]).toEqual([422, 'TREE_QUESTION_NOT_ASKABLE']);
    expect(detail(r)).toContain("another project's question");
  });
});
