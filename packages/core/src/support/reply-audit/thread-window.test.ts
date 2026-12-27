// @direct-test-of packages/core/src/support/reply-audit/audit.ts
// @direct-test-of packages/core/src/support/reply-audit/thread-window.ts
// @direct-test-of packages/core/src/support/semantic-judge.ts
// ISS-1814 (FB-1113): a later message of a member closed the audit's window, so the earlier answer fell
// out and a reply restating it read as a first answer. ISS-1815 (FB-1114): the audit's own reading of a
// reply's words, an inference stated as fact. Each case runs the audit's own path (`threadWindow`,
// `readingsOfWords`, `turnReadsOf`, `codeFindings`) with only the model replaced by a stand-in that answers
// from the brief it is handed, so a cut window or an unasked judge turns it red.

import { REPLY_RUBRIC } from '@forge/contracts/support-reply-audit';
import { describe, expect, it } from 'vitest';

import {
  INFERENCE_JUDGE_SYSTEM,
  type JudgeModel,
  LANGUAGE_JUDGE_SYSTEM,
} from '../semantic-judge.js';
import { codeFindings } from './judge.js';
import { readingsOfWords, threadWindow, turnReadsOf } from './thread-window.js';

const at = (m: number) => new Date(Date.UTC(2026, 11, 14, 9, m));
const reply = (text: string, m: number) => ({ kind: 'reply', input: { text }, at: at(m) });
const member = (text: string, m: number) => ({
  kind: 'message_in',
  actor: 'member',
  input: { text },
  at: at(m),
});

/** The findings the audit names for `text`, posted into a thread that held `rows`, under `model`. */
async function audited(text: string, rows: Parameters<typeof threadWindow>[0], model: JudgeModel) {
  const before = threadWindow(rows);
  const readings = await readingsOfWords(text, before, model);
  const reads = turnReadsOf({
    reads: [{ kind: 'operation', tool: 'read' }],
    acted: false,
    servedRead: false,
    masterAnswered: false,
    answeredBefore: before.replies.length > 0,
    ...readings,
    earlierAt: null,
  });
  return codeFindings({ text, roomKind: 'support', apiHosts: [], reads });
}

describe('a thread read for a repeat keeps the earlier answer after a later member message (ISS-1814)', () => {
  const ANSWER = 'The export lives under Reports, then CSV.';
  const THANKS = 'Thanks!';
  const RESTATED = 'You can find the export under Reports, then CSV.';
  const NEW_FACT = 'The CSV export now also has a PDF option under Reports.';
  const rows = [member('Where is the export?', 1), reply(ANSWER, 2), member(THANKS, 3)];

  // answers from what the brief holds: a repeat only where the post says what an earlier reply listed
  const briefs: string[] = [];
  const model: JudgeModel = async (req) => {
    briefs.push(req.user);
    if (req.system.includes('inference')) {
      return { ok: true, text: '{"inferredAsFact":false,"reason":"x"}', model: 'stand-in' };
    }
    const earlier = req.user.split('\n\nThe later post:')[0] ?? '';
    const post = req.user.split('The later post:\n')[1] ?? '';
    const repeat = earlier.includes('Reports, then CSV') && post.includes('Reports, then CSV');
    return { ok: true, text: JSON.stringify({ news: !repeat, reason: 'x' }), model: 'stand-in' };
  };

  it('keeps the reply and the later message in the window', () => {
    expect(threadWindow(rows)).toEqual({ replies: [ANSWER], asked: [THANKS] });
  });
  it('names a restatement after the later message one_voice', async () => {
    const found = await audited(RESTATED, rows, model);
    expect(found.filter((f) => f.line === 'one_voice')).toHaveLength(1);
  });
  it('lets a reply carrying a new fact after the later message through', async () => {
    expect(await audited(NEW_FACT, rows, model)).toEqual([]);
  });
  it('hands the judge the earlier reply and what was written since', async () => {
    briefs.length = 0;
    await audited(RESTATED, rows, model);
    expect(briefs.find((b) => b.includes('The later post'))).toBe(
      `The earlier replies:\n1. ${ANSWER}\n\nWhat people wrote after those replies:\n1. ${THANKS}\n\nThe later post:\n${RESTATED}`,
    );
  });
  it('reads no message of a member before the first reply, nor an agent row, as asked since', () => {
    expect(threadWindow([member('first', 1), reply(ANSWER, 2)]).asked).toEqual([]);
    expect(
      threadWindow([
        reply(ANSWER, 2),
        { kind: 'message_in', actor: 'core', input: { text: 'tell' }, at: at(3) },
      ]).asked,
    ).toEqual([]);
  });
  it('keeps the latest replies where a thread holds more than the window', () => {
    const many = Array.from({ length: 12 }, (_, i) => reply(`r${i}`, i + 1));
    const w = threadWindow(many);
    expect(w.replies).toHaveLength(8);
    expect(w.replies.at(-1)).toBe('r11');
  });
});

describe('a reply stating an inference as fact is named by the audit own reading (ISS-1815)', () => {
  // the three replies of FB-1114: an approximate scan count, a cause read from log timing, a sample
  // taken for the whole set
  const FACT = [
    'Khoảng 40 chỗ trong code có cùng lỗi này.', // i18n-allow: a reply of FB-1114
    'Nguyên nhân là return sớm lúc 04:21, nên các lần ghi bị mất.', // i18n-allow: a reply of FB-1114
    'Các shop Etsy đều lỗi, log hôm nay báo cùng một lỗi trên cả hai hub.', // i18n-allow: a reply of FB-1114
  ];
  const MARKED = [
    'About 40 places match by a scan with some false positives, not 40 confirmed.',
    'Likely the 04:21 early return: it fits the log timing, no line shows the rollback itself.',
    'The Etsy shops I read all fail; I did not check that every Etsy shop does.',
  ];
  // the stand-in reads the brief: it can only say "fact" where it was asked the inference question
  // under the served text, and answers by the shape the text names
  const seen: { system: string; user: string }[] = [];
  const model: JudgeModel = async (req) => {
    seen.push(req);
    const post = req.user.split('The post:\n')[1] ?? '';
    const asked = req.system === INFERENCE_JUDGE_SYSTEM;
    return {
      ok: true,
      text: JSON.stringify({ inferredAsFact: asked && FACT.includes(post), reason: 'x' }),
      model: 'stand-in',
    };
  };

  it.each(FACT)('names %s accurate, through the audit path', async (text) => {
    const found = await audited(text, [], model);
    expect(found.map((f) => f.line)).toEqual(['accurate']);
    expect(found[0]?.why).toContain('states an inference as confirmed fact');
  });
  it.each(MARKED)('names nothing of %s', async (text) => {
    expect(await audited(text, [], model)).toEqual([]);
  });
  it('asks the judge under the served inference text, once per reply, with the reply as posted', async () => {
    seen.length = 0;
    await audited(FACT[0] as string, [], model);
    expect(seen).toEqual([{ system: INFERENCE_JUDGE_SYSTEM, user: `The post:\n${FACT[0]}` }]);
  });
  it('names no finding where the judge could not read', async () => {
    const down: JudgeModel = async () => ({ ok: false, why: 'down' });
    expect(await audited(FACT[0] as string, [], down)).toEqual([]);
  });
  it('tells the judge a bare "about" before a number is no wording of inference', () => {
    expect(INFERENCE_JUDGE_SYSTEM).toContain(
      'A bare "about", "roughly" or "around" before a number',
    );
    expect(INFERENCE_JUDGE_SYSTEM).toContain('false positives');
    expect(INFERENCE_JUDGE_SYSTEM).toContain('not the whole set');
  });
});

describe('a reply is held to the language of the message it answers (ISS-1443, ISS-1717 c17)', () => {
  const ASKED = 'Đơn hàng của em đã giao chưa ạ?'; // i18n-allow: a Vietnamese writer
  const seen: { system: string; user: string }[] = [];
  const model: JudgeModel = async (req) => {
    seen.push(req);
    if (req.system !== LANGUAGE_JUDGE_SYSTEM) return { ok: false, why: 'another question' };
    return { ok: true, text: '{"keeps":false,"reason":"x"}', model: 'stand-in' };
  };

  it('hands the model the rubric line and the message answered, and names a break `language`', async () => {
    const read = await readingsOfWords('It was delivered.', threadWindow([]), model, ASKED);
    expect(read.language).toEqual({ answered: ASKED, read: 'broken' });
    expect(seen.find((r) => r.system === LANGUAGE_JUDGE_SYSTEM)?.user).toBe(
      `The message answered:\n${ASKED}\n\nThe reply:\nIt was delivered.`,
    );
    expect(LANGUAGE_JUDGE_SYSTEM).toContain(REPLY_RUBRIC.language);
    const found = codeFindings({
      text: 'It was delivered.',
      roomKind: 'support',
      apiHosts: [],
      reads: turnReadsOf({
        reads: [{ kind: 'operation', tool: 'read' }],
        acted: false,
        servedRead: false,
        masterAnswered: false,
        ...read,
        earlierAt: null,
      }),
    });
    expect(found.map((f) => f.line)).toEqual(['language']);
  });
  it('asks nothing where the thread holds no message of a person, and finds nothing unread', async () => {
    seen.length = 0;
    expect((await readingsOfWords('Hi.', threadWindow([]), model)).language).toBeUndefined();
    expect(seen.map((r) => r.system)).not.toContain(LANGUAGE_JUDGE_SYSTEM);
    const down: JudgeModel = async () => ({ ok: false, why: 'down' });
    const read = await readingsOfWords('Hi.', threadWindow([]), down, ASKED);
    expect(read.language?.read).toBe('unread');
  });
});
