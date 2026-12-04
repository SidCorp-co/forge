// @direct-test-of packages/core/src/support/semantic-judge.ts
// @direct-test-of packages/core/src/support/semantic-findings.ts
// ISS-1534 / ISS-1540 (owner 2026-12-04): the judge reads a reply against four tests and keeps a verdict
// and a reason per test; an unreadable answer is an error named, never a guessed pass; the findings name
// the room and the test. Every reply here is planted synthetic text, never a room's message.
import { SEMANTIC_TEST_NAMES, type SemanticReadings } from '@forge/contracts/support-judge';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../integrations/llm/index.js', () => ({ completeOnce: vi.fn() }));
vi.mock('../db/client.js', () => ({ db: {} }));

const { JUDGE_SYSTEM, judgeReplyText, parseReadings } = await import('./semantic-judge.js');
const { semanticBreaches, isSemanticRule } = await import('./semantic-findings.js');
const { agreementOf } = await import('./semantic-judge-store.js');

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
