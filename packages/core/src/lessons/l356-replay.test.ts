// @direct-test-of packages/core/src/lessons/consumers.ts
// ISS-2092 c13, the three threads forge L-356 learned from, replayed (ISS-1887, FB-1179): roto's
// answer to the agent's own question, a mistake of gwork's master the agent passed on from a case,
// and one of Orbit's master passed on by a tell. Paraphrased from the issue's record, no message
// copied. What a model reads is replayed as the prompt it is given; what core keeps of its verdict,
// and whose project it is charged to, is replayed through the same functions the consumer calls.

import { describe, expect, it } from 'vitest';
import { type ChatVerdict, chargedTo, chatClassifyPrompt, keepsCorrection } from './consumers.js';

const FORGE = 'forge-project';
const GWORK = 'gwork-project';
const ORBIT = 'orbit-project';

const verdict = (v: Partial<ChatVerdict>): ChatVerdict => ({
  correction: true,
  confidence: 0.92,
  what: 'It said the wrong thing.',
  ...v,
});

describe('c13: lessons blame the right party (forge L-356)', () => {
  it('roto’s answer to the agent’s own question: the prompt says an answer is no correction', () => {
    const prompt = chatClassifyPrompt(
      'Which host should the nightly import run on, the old one or the new one?',
      'Use the new one, the old one is retired.',
    );
    expect(prompt).toContain('An answer to a question the assistant asked is not a correction');
  });

  it('roto’s answer to the agent’s own question: a verdict reading it as an answer is kept as no correction', () => {
    const read = verdict({ what: 'It asked which host.', answersQuestion: true, confidence: 0.99 });
    expect(keepsCorrection(read)).toBe(false);
  });

  it('gwork’s mistake passed on from a case: the prompt carries the master’s words and asks whose they are', () => {
    const prompt = chatClassifyPrompt(
      'gwork says the staging config must be copied from production.',
      'No, staging keeps its own config; that was never the rule.',
      [],
      'Copy the staging config from production.',
    );
    expect(prompt).toContain('The assistant passed on what a master said');
    expect(prompt).toContain('Copy the staging config from production.');
    expect(prompt).toContain('Set `relayed`');
  });

  it('gwork’s mistake passed on from a case: it is charged to gwork’s project, naming gwork’s case', () => {
    const read = verdict({ what: 'The staging config rule was wrong.', relayed: true });
    expect(keepsCorrection(read)).toBe(true);
    const charged = chargedTo(read, { projectId: GWORK, caseId: 'case-g1' }, FORGE);
    expect(charged.projectId).toBe(GWORK);
    expect(charged.reason).toContain('Said by the master in case case-g1');
  });

  it('Orbit’s mistake passed on by a tell: it is charged to Orbit’s project, not forge’s room agent', () => {
    const read = verdict({ what: 'The quoted limit was wrong.', relayed: true });
    const charged = chargedTo(read, { projectId: ORBIT, caseId: null }, FORGE);
    expect(charged.projectId).toBe(ORBIT);
    expect(charged.projectId).not.toBe(FORGE);
  });

  it('happy: a real correction of the agent’s own wording is kept and charged to the room’s project', () => {
    const read = verdict({ what: 'It sent the member to the wrong page.' });
    expect(keepsCorrection(read)).toBe(true);
    const relayedButOwn = chargedTo(read, { projectId: GWORK, caseId: 'case-g1' }, FORGE);
    expect(relayedButOwn.projectId).toBe(FORGE);
    expect(relayedButOwn.reason).not.toContain('Said by the master');
  });
});
