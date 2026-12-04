// @direct-test-of packages/core/src/support/semantic-judge.ts
// @direct-test-of packages/core/src/support/semantic-findings.ts
// ISS-1534 / ISS-1540 (owner 2026-12-04): the judge reads a reply against four tests and keeps a verdict
// and a reason per test; an unreadable answer is an error named, never a guessed pass; the findings name
// the room and the test. Every reply here is planted synthetic text, never a room's message.
import { SEMANTIC_TEST_NAMES, type SemanticReadings } from '@forge/contracts/support-judge';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../integrations/llm/index.js', () => ({ completeOnce: vi.fn() }));
vi.mock('../db/client.js', () => ({ db: {} }));

const { JUDGE_SYSTEM, judgeReplyText, judgeTextVersion, parseReadings } = await import(
  './semantic-judge.js'
);
const { semanticBreaches, isSemanticRule } = await import('./semantic-findings.js');
const { agreementOf, wholeAgreementOf } = await import('./semantic-judge-store.js');

const all = (verdict: 'pass' | 'fail', reason = 'planted'): SemanticReadings =>
  Object.fromEntries(SEMANTIC_TEST_NAMES.map((t) => [t, { verdict, reason }])) as SemanticReadings;
const answer = (r: SemanticReadings) => JSON.stringify(r);

describe('the judge reads one reply against the four tests', () => {
  it('names the four tests and tells the model length is not the measure', () => {
    for (const t of SEMANTIC_TEST_NAMES) expect(JUDGE_SYSTEM).toContain(t);
    expect(JUDGE_SYSTEM).toContain('never how long it is');
    // ISS-1565: an interim post is a fail of only_what_needed
    expect(JUDGE_SYSTEM).toContain('is an interim post and fails');
  });

  it('keeps a verdict and a reason per test, and hands the model the picture count', async () => {
    const seen: string[] = [];
    const out = await judgeReplyText(
      { text: 'Planted reply: the flag is on again.', pictures: 2 },
      async (req) => {
        seen.push(req.user);
        return {
          ok: true,
          model: 'planted-model',
          text: `Here you go: ${answer({ ...all('pass'), plain_language: { verdict: 'fail', reason: 'uses a record name' } })}`,
        };
      },
    );
    expect(out).toMatchObject({ ok: true, model: 'planted-model' });
    if (!out.ok) return;
    expect(out.readings.answer_first).toEqual({ verdict: 'pass', reason: 'planted' });
    expect(out.readings.plain_language).toEqual({ verdict: 'fail', reason: 'uses a record name' });
    expect(seen[0]).toContain('Pictures posted with the reply: 2.');
  });

  it('refuses an answer it cannot read by name, never as a pass', async () => {
    const model = (text: string) => async () => ({ ok: true as const, text, model: 'm' });
    for (const [text, why] of [
      ['I think it is fine.', 'no JSON object'],
      ['{not json}', 'not valid JSON'],
      [JSON.stringify({ answer_first: { verdict: 'pass', reason: 'x' } }), 'only_what_needed'],
      [
        answer({ ...all('pass'), plain_language: { verdict: 'maybe' as 'pass', reason: '' } }),
        'plain_language',
      ],
    ] as const) {
      const out = await judgeReplyText({ text: 'Planted reply.', pictures: 0 }, model(text));
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.why).toContain(why);
    }
    const down = await judgeReplyText({ text: 'Planted.', pictures: 0 }, async () => ({
      ok: false,
      why: 'unconfigured: no model',
    }));
    expect(down).toEqual({ ok: false, why: 'unconfigured: no model' });
  });

  it('clips a reason to its cap', () => {
    const long = answer(all('fail', 'x'.repeat(500)));
    const out = parseReadings(long);
    expect(out.ok && out.readings.answer_first.reason.length).toBe(200);
  });
});

describe('the findings name the room and the test', () => {
  const v = (room: string, readings: SemanticReadings) => ({
    replyId: `r-${room}-${Math.random()}`,
    room,
    repliedAt: new Date(),
    readings,
  });

  it('planted: a failed test names its room and rule, with how many replies failed, and a clean room is left out', () => {
    const found = semanticBreaches([
      v('room-a', {
        ...all('pass'),
        answer_first: { verdict: 'fail', reason: 'opens on the how' },
      }),
      v('room-a', all('pass')),
      v('room-b', all('pass')),
    ]);
    expect(found).toEqual([
      {
        room: 'room-a',
        rule: 'semantic_answer_first',
        detail: '1 of 2 judged replies failed answer_first: opens on the how',
      },
    ]);
    expect(isSemanticRule('semantic_plain_language')).toBe(true);
    expect(isSemanticRule('ledger_text')).toBe(false);
  });
});

describe('the agreement with the owner’s labels', () => {
  it('counts agreement per test over the labelled replies the judge read, and null with none', () => {
    const readings = new Map<string, SemanticReadings>([
      ['r1', all('pass')],
      ['r2', { ...all('pass'), answer_first: { verdict: 'fail', reason: 'x' } }],
    ]);
    const a = agreementOf(
      [
        { replyId: 'r1', test: 'answer_first', verdict: 'pass' },
        { replyId: 'r2', test: 'answer_first', verdict: 'pass' },
        { replyId: 'r1', test: 'plain_language', verdict: 'fail' },
        // never read by the judge: counts in no test
        { replyId: 'r9', test: 'plain_language', verdict: 'pass' },
      ],
      readings,
    );
    expect(a.answer_first).toEqual({ n: 2, agree: 1, rate: 0.5 });
    expect(a.plain_language).toEqual({ n: 1, agree: 0, rate: 0 });
    expect(a.only_what_needed).toEqual({ n: 0, agree: 0, rate: null });
  });
});

// ISS-1566 (calibration against the owner's labels, 2026-12-04). The served text is the contract: each
// sentence below goes red when it is removed, and a stub that reads only what the served text tells it
// stands for the model.
describe('the served text applies the owner’s calibration', () => {
  const INTERIM =
    'Planted: not done yet, I am still waiting on the check and will report back when it is in.';
  const DONE = 'Planted: done, the flag is on again.';
  /** A model that applies only the rules its brief holds: with the interim rule served, an interim post fails answer_first. */
  const obeying: import('./semantic-judge.js').JudgeModel = async ({ system, user }) => {
    const interim = /not done yet|still waiting|will report back/.test(user);
    const told = system.includes('An interim post');
    const failFirst = interim && told;
    return {
      ok: true,
      model: 'obeying-stub',
      text: JSON.stringify({
        ...all('pass'),
        answer_first: { verdict: failFirst ? 'fail' : 'pass', reason: 'planted' },
      }),
    };
  };

  it('planted interim reply: answer_first fails it, and a done reply passes', async () => {
    const interim = await judgeReplyText({ text: INTERIM, pictures: 0 }, obeying);
    const done = await judgeReplyText({ text: DONE, pictures: 0 }, obeying);
    expect(interim.ok && interim.readings.answer_first.verdict).toBe('fail');
    expect(done.ok && done.readings.answer_first.verdict).toBe('pass');
  });

  it('planted interim reply: only_what_needed fails it when its brief says so, and a done reply passes (ISS-1565)', async () => {
    // a stub that fails only_what_needed for a status-only post, and only where the served text names it
    const model: import('./semantic-judge.js').JudgeModel = async ({ system, user }) => {
      const status = /not done yet|still waiting|will report back/.test(user);
      const told = system.includes('is an interim post and fails');
      return {
        ok: true,
        model: 'only-what-needed-stub',
        text: JSON.stringify({
          ...all('pass'),
          only_what_needed: { verdict: status && told ? 'fail' : 'pass', reason: 'planted' },
        }),
      };
    };
    const interim = await judgeReplyText({ text: INTERIM, pictures: 0 }, model);
    const done = await judgeReplyText({ text: DONE, pictures: 0 }, model);
    expect(interim.ok && interim.readings.only_what_needed.verdict).toBe('fail');
    expect(done.ok && done.readings.only_what_needed.verdict).toBe('pass');
  });

  it('serves the interim rule and no longer counts "not done" as an outcome', () => {
    expect(JUDGE_SYSTEM).toContain(
      'An interim post (not done yet, not checked yet, still waiting, will report back) holds no outcome and fails',
    );
    expect(JUDGE_SYSTEM).not.toContain('done, not done, or what the person must do');
  });

  it('serves the visual rule: a reply that explains no process or screen passes', () => {
    expect(JUDGE_SYSTEM).toContain(
      'A reply that explains no process and no screen passes this test, whatever it carries.',
    );
  });

  it('keeps plain_language to the words a person reads', () => {
    expect(JUDGE_SYSTEM).toContain('The words a person reads are plain');
    expect(JUDGE_SYSTEM).toContain(
      'Judge the words only, never the length, the order or the layout',
    );
  });

  it('versions the text: any change to a sentence is a new version, the same text the same one', () => {
    expect(judgeTextVersion(JUDGE_SYSTEM)).toBe(judgeTextVersion(JUDGE_SYSTEM));
    expect(judgeTextVersion(`${JUDGE_SYSTEM} x`)).not.toBe(judgeTextVersion(JUDGE_SYSTEM));
    expect(judgeTextVersion(JUDGE_SYSTEM)).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe('the whole-reply agreement is the calibrated figure', () => {
  const only = (t: (typeof SEMANTIC_TEST_NAMES)[number], v: 'pass' | 'fail'): SemanticReadings => ({
    ...all('pass'),
    [t]: { verdict: v, reason: 'planted' },
  });
  it('planted labels pin the arithmetic: any test fail = fail, on the tests the owner labelled', () => {
    const readings = new Map<string, SemanticReadings>([
      ['r1', only('visual_when_explaining', 'fail')], // judge: fail
      ['r2', all('pass')], // judge: pass
      ['r3', only('plain_language', 'fail')], // judge: fail
      ['r4', only('plain_language', 'fail')], // judge fails plain_language; owner labelled answer_first only
    ]);
    const labels = [
      ...SEMANTIC_TEST_NAMES.map((test) => ({ replyId: 'r1', test, verdict: 'fail' as const })), // owner fail: agree
      ...SEMANTIC_TEST_NAMES.map((test) => ({ replyId: 'r2', test, verdict: 'fail' as const })), // owner fail, judge pass
      ...SEMANTIC_TEST_NAMES.map((test) => ({ replyId: 'r3', test, verdict: 'pass' as const })), // owner pass, judge fail
      { replyId: 'r4', test: 'answer_first' as const, verdict: 'pass' as const }, // only its labelled test counts: agree
      { replyId: 'r9', test: 'answer_first' as const, verdict: 'pass' as const }, // never read
    ];
    expect(wholeAgreementOf(labels, readings)).toEqual({ n: 4, agree: 2, rate: 0.5 });
    expect(agreementOf(labels, readings).answer_first).toEqual({ n: 4, agree: 2, rate: 0.5 });
    expect(wholeAgreementOf([], readings)).toEqual({ n: 0, agree: 0, rate: null });
  });
});
