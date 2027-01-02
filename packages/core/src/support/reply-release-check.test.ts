// @direct-test-of packages/core/src/support/reply-release-check.ts
// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/support/reply-release-bars.ts
// ISS-1524 (orchestrator ruling 2026-12-02): the release check regenerates replies with the CURRENT
// prompt over the exported fixtures and judges them with the same audit. Proven end to end on the
// synthetic fixture with a stubbed model: a good reply passes, each planted bad reply fails naming
// the thread and the rule, a model that cannot answer is not_run (never a pass), and the prompt the
// model is handed is the room agent's current guide and the thread's own inputs.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { BarBreach } from './reply-metrics.js';
import { barOwnerSeq } from './reply-release-bars.js';
import {
  currentSystemPrompt,
  PICTURE_LINES_TAUGHT,
  type ReplayModel,
  readFixtures,
  releaseReplayCheck,
  replayedPictures,
  replayUserMessage,
  roomAgentTouched,
} from './reply-release-check.js';
import type { ThreadFixture } from './thread-fixture.js';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '../../tests/fixtures/room-threads');
const synthetic = JSON.parse(
  readFileSync(join(DIR, 'synthetic-login-rejected.json'), 'utf8'),
) as ThreadFixture;
const fixtures = [{ name: 'synthetic-login-rejected.json', fixture: synthetic }];
const touching = [
  'packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql',
];
const says =
  (text: string): ReplayModel =>
  async () => ({ ok: true, text });

const PROMPT = await currentSystemPrompt();

describe('which release needs the check', () => {
  it('a room agent file touches it; an unrelated one does not', () => {
    expect(
      roomAgentTouched([
        'packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql',
        'packages/core/src/support/room-conduct.ts',
        'packages/core/src/support/reply-audit/code-lines.ts',
        'packages/core/src/support/act-cards.ts',
        'packages/core/tests/fixtures/room-threads/x.json',
        'packages/core/src/issues/merge-marker.ts',
        'packages/core/src/support/reply-audit/judge.test.ts',
        'packages/web-v2/src/app.tsx',
      ]),
    ).toEqual([
      'packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql',
      'packages/core/src/support/room-conduct.ts',
      'packages/core/src/support/reply-audit/code-lines.ts',
      'packages/core/src/support/act-cards.ts',
      'packages/core/tests/fixtures/room-threads/x.json',
    ]);
  });

  it('a release changing only the reply card requires the replay (ISS-1534 criterion 3)', () => {
    expect(roomAgentTouched(['packages/core/src/support/reply-card.ts'])).toEqual([
      'packages/core/src/support/reply-card.ts',
    ]);
  });

  it('every reply rule has an owner issue, so its breach reopens one; none is left ownerless (ISS-1534)', () => {
    const owners: Record<BarBreach['rule'], number> = {
      ledger_text: 1534,
      burst: 1534,
      over_budget: 1535,
      post_per_message: 1535,
      correction_post: 1535,
      ask_decisions: 1535,
      ask_recommendation: 1535,
      escalation_post: 1535,
      unreachable_place: 1535,
      coordination_post: 1535,
      no_investigation: 1535,
      internal_progress_post: 1535,
      tell_unposted: 1585,
      tell_edited: 1585,
      late_edit: 1588,
    };
    for (const [rule, seq] of Object.entries(owners)) {
      expect(barOwnerSeq(rule as BarBreach['rule']), rule).toBe(seq);
    }
  });

  it('a release touching none is not_required and calls no model', async () => {
    let called = false;
    const report = await releaseReplayCheck({
      changedFiles: ['packages/web-v2/src/app.tsx'],
      fixtures,
      allowSynthetic: true,
      model: async () => {
        called = true;
        return { ok: true, text: 'x' };
      },
    });
    expect(report.verdict).toBe('not_required');
    expect(called).toBe(false);
  });
});

describe('the check over a fixture, the model stubbed', () => {
  it('a short good reply passes', async () => {
    const report = await releaseReplayCheck({
      changedFiles: touching,
      fixtures,
      allowSynthetic: true,
      model: says('Your account is unlocked; please try again.'),
    });
    expect(report).toMatchObject({ verdict: 'pass', threads: 1, replies: 1, findings: [] });
  });

  it('names each thread it ran, so a reader sees which real threads the figures cover (ISS-2318 c5)', async () => {
    const real = { ...synthetic, synthetic: false };
    const two = [
      { name: 'adminhub-double-reply', fixture: real },
      { name: 'sidcrm-group', fixture: real },
    ];
    const model = says('Your account is unlocked; please try again.');
    const passed = await releaseReplayCheck({ changedFiles: touching, fixtures: two, model });
    expect(passed.reason).toContain('over 2 real thread(s) (adminhub-double-reply, sidcrm-group)');
    const partial = await releaseReplayCheck({
      changedFiles: touching,
      fixtures: two.slice(1),
      model,
      expected: ['adminhub-double-reply', 'sidcrm-group'],
    });
    expect(partial.verdict).toBe('not_run');
    expect(partial.reason).toContain('(sidcrm-group)');
    const failed = await releaseReplayCheck({
      changedFiles: touching,
      fixtures: two.slice(1),
      model: says('The picture is at /home/dev/shots/login.png.'),
    });
    expect(failed.reason).toContain('over 1 real thread(s) (sidcrm-group)');
  });

  it.each([
    ['one_voice', 'The master handed it over to the team.'],
    ['no_box_path', 'The picture is at /home/dev/shots/login.png.'],
    ['look_before_screen_claim', 'The sign-in button is visible again.'],
  ])('a reply breaking %s fails naming the thread and the rule', async (rule, text) => {
    const report = await releaseReplayCheck({
      changedFiles: touching,
      fixtures,
      allowSynthetic: true,
      model: says(text),
    });
    expect(report.verdict).toBe('fail');
    expect(report.findings.map((f) => f.rule)).toEqual([rule]);
    expect(report.reason).toContain(`thread synthetic-login-rejected.json reply r1 breaks ${rule}`);
  });

  // ISS-1534 (release 0.4.0-dev.982 replay): the replay suffix tells the model what the replies broke
  it('the replay prompt bars repeating a seen screen back and pressing a named control', () => {
    const prompt = PROMPT.split(/\s+/).join(' ');
    expect(prompt).toContain("never repeat back as the screen's state what a person says they see");
    expect(prompt).toContain('to press or click a named control');
  });

  it('a silent answer posts nothing and fails nothing', async () => {
    const report = await releaseReplayCheck({
      changedFiles: touching,
      fixtures,
      allowSynthetic: true,
      model: says('SILENT'),
    });
    expect(report.verdict).toBe('pass');
  });

  it('a model that cannot answer is not_run, never a pass', async () => {
    const report = await releaseReplayCheck({
      changedFiles: touching,
      fixtures,
      allowSynthetic: true,
      model: async () => ({ ok: false, why: 'unconfigured: no chat model' }),
    });
    expect(report.verdict).toBe('not_run');
    expect(report.reason).toContain('no pass');
    expect(report.reason).toContain('synthetic-login-rejected.json reply r1');
  });

  it('with only a synthetic fixture and no allowance it is not_run, naming the missing export', async () => {
    const report = await releaseReplayCheck({
      changedFiles: touching,
      fixtures,
      model: says('fine'),
    });
    expect(report.verdict).toBe('not_run');
    expect(report.reason).toContain('no real-thread fixture');
  });
});

describe('the prompt is the room agent’s current one', () => {
  it('carries the guide as it stands and the thread’s inputs, so changing a text changes the model’s input', async () => {
    const seen: { system: string; user: string }[] = [];
    await releaseReplayCheck({
      changedFiles: touching,
      fixtures,
      allowSynthetic: true,
      model: async (req) => {
        seen.push(req);
        return { ok: true, text: 'ok' };
      },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.system).toContain('Say only what the person needs');
    expect(seen[0]?.system).toBe(PROMPT);
    expect(seen[0]?.user).toContain('member-1');
    expect(seen[0]?.user).toContain('the login page rejects me');
    expect(seen[0]?.user).toContain('Fact for the agent');
    expect(replayUserMessage(synthetic, 'r1')).toBe(seen[0]?.user);
  });

  it('a system prompt without the rule is what a changed guide would hand over', async () => {
    const seen: string[] = [];
    await releaseReplayCheck({
      changedFiles: touching,
      fixtures,
      allowSynthetic: true,
      system: PROMPT.split('Say only what the person needs').join(''),
      model: async (req) => {
        seen.push(req.system);
        return { ok: true, text: 'ok' };
      },
    });
    expect(seen[0]).not.toContain('Say only what the person needs');
  });

  it('reads the fixtures the export made', () => {
    expect(readFixtures().map((f) => f.name)).toContain('synthetic-login-rejected.json');
  });
});

// ISS-1727 (owner 2026-12-09): the replay counts purposeless posts per case, before and after; a count, never a refusal
describe('the replay counts posts that give the person nothing', () => {
  const noisy: ThreadFixture = {
    ...synthetic,
    replies: [
      { ...synthetic.replies[0], id: 'r1', text: 'Checking…' },
      { ...synthetic.replies[0], id: 'r2', offsetSeconds: 60, text: 'It is in progress.' },
    ] as ThreadFixture['replies'],
  };
  const run = (fx: ThreadFixture, text: string) =>
    releaseReplayCheck({
      changedFiles: touching,
      fixtures: [{ name: 'noisy', fixture: fx }],
      allowSynthetic: true,
      model: says(text),
    });

  it('reports what the recorded thread held and what the current prompt wrote, the second lower', async () => {
    const report = await run(noisy, 'Your account is unlocked; please try again.');
    expect(report.purposeless).toEqual({ recorded: 2, regenerated: 0 });
    expect(report.reason).toContain('2 recorded, 0 on the current prompt');
  });

  it('counts a planted unasked "checking" post as one, and refuses nothing', async () => {
    const report = await run(synthetic, 'Checking…');
    expect(report.purposeless).toEqual({ recorded: 0, regenerated: 1 });
    expect(report.verdict).toBe('pass');
  });

  it('teaches the purpose test in the guide the room session reads', () => {
    const guide = PROMPT;
    expect(guide).toMatch(/purpose/i);
    expect(guide).toMatch(/value/i);
  });
});

const inTurn = (texts: string[]): ReplayModel => {
  let i = 0;
  return async () => ({ ok: true, text: texts[i++] ?? 'SILENT' });
};

describe('the replay counts the shape of the replies, before and after', () => {
  const report7 = [
    'Your account was locked after five tries.',
    'I looked at the sign-in log.',
    'The lock started at 08:50.',
    'It came from the old password.',
    'The password is still the old one.',
    'The lock lifts on its own after a day.',
    'Nothing else changed on the account.',
  ].join('\n');
  const recorded: ThreadFixture = {
    ...synthetic,
    replies: [
      { ...synthetic.replies[0], id: 'r1', text: report7 },
      {
        ...synthetic.replies[0],
        id: 'r2',
        offsetSeconds: 60,
        text: 'Should I unlock it now or reset your password instead? Either way works.',
      },
      {
        ...synthetic.replies[0],
        id: 'r3',
        offsetSeconds: 90,
        text: 'Your account is unlocked.\nPlease sign in again.',
      },
    ] as ThreadFixture['replies'],
  };
  const block = [
    'Which way do you want your account back?',
    '1) Unlock it now - you keep the old password',
    '2) Reset the password - a new one by email',
    'I recommend 1: it is the quickest.',
    'Reply 1 or 2',
  ].join('\n');
  const run = (model: ReplayModel) =>
    releaseReplayCheck({
      changedFiles: touching,
      fixtures: [{ name: 'shaped', fixture: recorded }],
      allowSynthetic: true,
      model,
    });

  it('counts questions, the ones in the block shape, the median and longest reply in lines', async () => {
    const report = await run(inTurn(['Your account is unlocked.', block, 'Please sign in again.']));
    expect(report.shape).toMatchObject({
      before: { replies: 3, questions: 1, questionsInShape: 0, medianLines: 2, longestLines: 7 },
      after: { replies: 3, questions: 1, questionsInShape: 1, medianLines: 1, longestLines: 5 },
    });
    expect(report.reason).toContain('questions in shape 0/1 before, 1/1 after');
  });

  it('counts only what the current prompt posted: a silent answer is no reply', async () => {
    const report = await run(inTurn(['SILENT', 'SILENT', 'Please sign in again.']));
    expect(report.shape?.after).toMatchObject({
      replies: 1,
      questions: 0,
      questionsInShape: 0,
      medianLines: 1,
      longestLines: 1,
    });
  });

  it('counts, before and after, the screens and flows owing a picture and those carrying one (ISS-2318 c4)', async () => {
    const screen = 'The Refund button sits at the top right of the order page.';
    const flow = 'The approval flow is: staff creates the order, then the warehouse ships it.';
    const pictured: ThreadFixture = {
      ...synthetic,
      replies: [
        { ...synthetic.replies[0], id: 'r1', text: screen, looks: 1, pictures: 1 },
        { ...synthetic.replies[0], id: 'r2', offsetSeconds: 60, text: flow, looks: 0, pictures: 1 },
        {
          ...synthetic.replies[0],
          id: 'r3',
          offsetSeconds: 90,
          text: screen,
          looks: 0,
          pictures: 1,
        },
        {
          ...synthetic.replies[0],
          id: 'r4',
          offsetSeconds: 99,
          text: flow,
          looks: 0,
          pictures: undefined,
        },
      ] as ThreadFixture['replies'],
    };
    const report = await releaseReplayCheck({
      changedFiles: touching,
      fixtures: [{ name: 'pictured', fixture: pictured }],
      allowSynthetic: true,
      model: inTurn([screen, flow, 'SILENT', 'SILENT']),
    });
    expect(report.shape?.before.pictures).toEqual({
      screens: 2,
      screensPictured: 1,
      flowsAndChoices: 2,
      flowsAndChoicesPictured: 1,
      unrecorded: 1,
    });
    expect(report.shape?.after.pictures).toEqual({
      screens: 1,
      screensPictured: 0,
      flowsAndChoices: 1,
      flowsAndChoicesPictured: 0,
      unrecorded: 0,
    });
    expect(report.reason).toContain(
      "screens with a look's picture 1/2 before, 0/1 after; flows and choices pictured 1/2 before, 0/1 after (1 recorded replies kept no picture count)",
    );
  });

  it('carries no shape where nothing was regenerated', async () => {
    const notRequired = await releaseReplayCheck({
      changedFiles: ['packages/web-v2/src/app.tsx'],
      fixtures: [{ name: 'shaped', fixture: recorded }],
      allowSynthetic: true,
      model: says('x'),
    });
    expect(notRequired.shape).toBeUndefined();
    const notRun = await run(async () => ({ ok: false, why: 'unconfigured' }));
    expect(notRun.verdict).toBe('not_run');
    expect(notRun.shape).toBeUndefined();
  });
});

describe("the replay counts a reply's pictures and each thread's own figures", () => {
  // ISS-2398 c3: a replay ran no tool, so it counted 0 of 38 screens pictured whatever the prompt taught
  it('counts the pictures a replayed reply names in its picture lines, and keeps them out of its lines', async () => {
    const screen = 'The Refund button is missing for you; here is the order page.';
    const flow = 'The approval flow is: staff creates the order, then the warehouse ships it.';
    const report = await releaseReplayCheck({
      changedFiles: touching,
      fixtures: [
        {
          name: 'pictured',
          fixture: {
            ...synthetic,
            replies: [
              { ...synthetic.replies[0], id: 'r1', text: screen, looks: 0, pictures: 0 },
              { ...synthetic.replies[0], id: 'r2', offsetSeconds: 60, text: flow, looks: 0 },
            ] as ThreadFixture['replies'],
          },
        },
      ],
      allowSynthetic: true,
      model: inTurn([
        `${screen}\n[shot: order page, desktop, marked: the Refund button]`,
        `${flow}\n[diagram: create, approve, ship]`,
      ]),
    });
    expect(report.shape?.after.pictures).toMatchObject({
      screens: 1,
      screensPictured: 1,
      flowsAndChoices: 1,
      flowsAndChoicesPictured: 1,
    });
    expect(report.shape?.after.medianLines).toBe(1);
    expect(PROMPT).toContain(PICTURE_LINES_TAUGHT);
  });

  it('a diagram line does not picture a screen, and the audit reads a shot line as the look it names, never a diagram line', async () => {
    const drawn = replayedPictures('The sign-in button is visible again.\n[diagram: sign in]');
    expect(drawn).toEqual({ text: 'The sign-in button is visible again.', shots: 0, pictures: 1 });
    // ISS-2398: a fixture masks a name as [name], and the line naming that page keeps it inside
    expect(
      replayedPictures(
        'Tick it, then save.\n[shot: supplier [name], desktop, marked: the [name] box]\n[diagram: tick [name] → save → map]',
      ),
    ).toEqual({ text: 'Tick it, then save.', shots: 1, pictures: 2 });
    const replay = (text: string) =>
      releaseReplayCheck({
        changedFiles: touching,
        fixtures,
        allowSynthetic: true,
        model: says(text),
      });
    const shot = await replay(
      'The sign-in button is visible again.\n[shot: sign-in page, phone, marked: the button]',
    );
    expect(shot.findings).toEqual([]);
    const diagram = await replay('The sign-in button is visible again.\n[diagram: sign in]');
    expect(diagram.findings.map((f) => f.rule)).toEqual(['look_before_screen_claim']);
  });

  it('tells the model a look opens in the replay, so it never answers that it has not seen the screen (ISS-2398 c3)', () => {
    const prompt = PROMPT.split(/\s+/).join(' ');
    expect(prompt).toContain('a look (support.look with mark) always opens');
    expect(prompt).not.toContain(
      'You do not see what the look shows, so never say what a screen shows',
    );
    expect(prompt).toContain('carries the marked shot of a look you take in this turn');
  });

  it("writes each thread's own figures, before and after, on the record and in the reason", async () => {
    const real = { ...synthetic, synthetic: false };
    const report = await releaseReplayCheck({
      changedFiles: touching,
      fixtures: [
        { name: 'adminhub-double-reply', fixture: real },
        { name: 'sidcrm-group', fixture: real },
      ],
      model: says('Your account is unlocked; please try again.'),
    });
    expect(report.shape?.threads?.map((t) => t.thread)).toEqual([
      'adminhub-double-reply',
      'sidcrm-group',
    ]);
    expect(report.shape?.threads?.[1]?.after).toMatchObject({ replies: 1, medianLines: 1 });
    expect(report.reason).toContain(
      'Reply shape by thread: adminhub-double-reply: questions in shape',
    );
    expect(report.reason).toContain('. sidcrm-group: questions in shape');
    expect(report.reason.length).toBeLessThanOrEqual(900);
  });
});
