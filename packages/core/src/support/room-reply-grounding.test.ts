// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// @direct-test-of packages/core/src/support/reply-audit/judge.ts
// @direct-test-of packages/core/src/support/reply-audit/code-lines.ts
// @direct-test-of packages/core/src/support/semantic-judge.ts
// ISS-1815 (FB-1114), ISS-1803, ISS-1798 (FB-1096, L-344), ISS-1795 (FB-1093), ISS-1811 (FB-1109, REQ-103):
// the room reply step stated inference as fact, walked an owner through another system's screens,
// called a release current from a download read, and gave clicks it had not seen. L-78: the fix is the
// text the step reads and the audit's reading, in Forge, never a check in a client project. Each case
// is a paraphrase of one audited reply; the test goes red on the text and audit served before.

import { describe, expect, it } from 'vitest';
import { getGuide } from '../guides/registry.js';
import { servedGuideBody } from '../guides/served.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { type AuditedReply, codeFindings } from './reply-audit/judge.js';
import { INFERENCE_JUDGE_SYSTEM, type JudgeModel, judgeInferenceAsFact } from './semantic-judge.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const guide = getGuide('room-agent');
const prose = (guide ? servedGuideBody(guide) : '').split(/\s+/).join(' ');
const reads = { thisTurn: true, earlierAt: null, looked: true, handedOn: true };

describe('the guide separates what was verified from what was inferred (ISS-1815, ISS-1803)', () => {
  it('words an approximate count, a cause from timing and a sample as inference', () => {
    for (const taught of [
      'read the current thread and the authoritative records that apply',
      'a decision you cite keeps the scope and the conditions it was recorded with',
      'an approximate or sampled count is "about N, not counted exactly"',
      'a cause read from timing or from two things happening together is "likely X, it fits the timing, not confirmed"',
      'what a sample showed is never said of the whole set',
      '"Confirmed", "the cause is", "all" and an exact number are for verified claims alone',
      "never a secret, a credential or another project's internals",
    ]) {
      expect(prose, taught).toContain(taught);
    }
  });
});

describe('a reply stating an inference as confirmed fact is named accurate by the audit (ISS-1815)', () => {
  // the three FB-1114 shapes: an approximate scan count, a cause from timing, a sample for the set
  const SHAPES = [
    'Confirmed: 1,200 scans were lost last night.',
    'The cause is the 2am deploy, since the errors started right after it.',
    'All 40 sites have the wrong mapping; I checked three of them.',
  ];
  const HEDGED = [
    'About 1,200 scans were lost, not counted exactly.',
    'It is likely the 2am deploy, it fits the timing, not confirmed.',
    'The three sites I read have the wrong mapping; the other 37 are not read.',
  ];
  const model: JudgeModel = async (req) => {
    const post = req.user.split('The post:\n')[1] ?? '';
    return {
      ok: true,
      text: JSON.stringify({ inferredAsFact: SHAPES.includes(post), reason: 'x' }),
      model: 'm',
    };
  };
  const audited = async (text: string) => {
    const inference = await judgeInferenceAsFact(text, model);
    return codeFindings({
      text,
      roomKind: 'support',
      apiHosts: [],
      reads: { ...reads, inference },
    } as AuditedReply).map((f) => f.line);
  };

  it.each(SHAPES)('holds back %s', async (shape) => {
    expect(await audited(shape)).toEqual(['accurate']);
  });
  it.each(HEDGED)('lets %s through', async (text) => {
    expect(await audited(text)).toEqual([]);
  });
  it('names the three shapes to the judge and reads no guess where it cannot read', async () => {
    for (const w of ['approximate', 'timing', 'whole set'])
      expect(INFERENCE_JUDGE_SYSTEM).toContain(w);
    const none: JudgeModel = async () => ({ ok: false, why: 'down' });
    expect(await judgeInferenceAsFact('x', none)).toBe('unread');
  });
});

describe('an owner-only step in an outside system is told as the outcome, never click steps (ISS-1798)', () => {
  // the three FB-1096 audited replies, paraphrased; a room of a product's users, no Forge named
  const STEPS = [
    'On GitHub go to Settings, open the App and click Accept new permissions.',
    'Open the GitHub installation page again and click the Accept button.',
    'Here are the steps on GitHub: open the installation page, then press the Review request button.',
  ];
  const OUTCOME =
    'The App needs the new permission accepted on the GitHub organization, which only its owner can do.';
  const lines = (text: string) =>
    codeFindings({ text, roomKind: 'support', apiHosts: [], reads } as AuditedReply)
      .filter((f) => f.line === 'no_ui_directions')
      .map((f) => f.line);

  it.each(STEPS)('holds back %s', (text) => {
    expect(lines(text)).toEqual(['no_ui_directions']);
  });
  it('lets the outcome and who can do it through', () => {
    expect(lines(OUTCOME)).toEqual([]);
  });
  it('is taught in the guide', () => {
    expect(prose).toContain('is told as the outcome needed and who can do it, in one line');
    expect(prose).toContain("Never the click path of that system's screens");
  });
});

describe('a release is current from the release record, and a notice with an answer stays short (ISS-1795)', () => {
  it('teaches the record as the ground and the short form for both', () => {
    expect(prose).toContain(
      "That a release is current is the release record's word, read in this turn with support.releases",
    );
    expect(prose).toContain('never a read of the download endpoint, the file or the page it names');
    expect(prose).toContain(
      'keep the short form: the answer first in one line, the notice in one more, in one post and with no recap',
    );
  });
});

describe('a screen is verified before clicks are given, and a credential reset names its follow-on (ISS-1811)', () => {
  it('teaches the gap, the guide that follows, and the private hand-over', () => {
    expect(prose).toContain(
      'A reply that did not look gives no inferred clicks and no conclusion about what the screen allows',
    );
    expect(prose).toContain('an illustrated guide follows in this thread, never a date');
    expect(prose).toContain('arrives in one message as one PDF with a picture per step');
    expect(prose).toContain(
      'hand each new credential privately to the one account holder it belongs to, never in the room, never in a picture',
    );
  });
});
