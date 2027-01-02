import { describe, expect, it } from 'vitest';
import {
  type RecallCorpus,
  type RecallSearcher,
  recallCorpusSchema,
  runRecallCheck,
} from './recall-check.js';

const corpus: RecallCorpus = {
  projectId: '0b6a6f3e-3c2f-4f55-9d55-3f0c9c1f2a11',
  knowledge: {
    key: 'release-tags',
    text: 'A release is tagged v<version> on the commit it ships.',
    paraphrases: [
      'label every shipped build by its number',
      'mark each deploy with its semver name',
      'put a numbered marker on what goes out',
      'name shipped builds after their number',
      'every rollout gets its numbered label',
    ],
  },
  memory: {
    key: '450e36da',
    text: 'When a measure compares a completed time window against a baseline, keep the issue on hold until the full window has ended.',
    paraphrases: [
      'postpone evaluation till every day of that span elapsed',
      'do not evaluate an unfinished period',
      'wait out an entire interval before contrasting figures',
      'never judge partial data for a span still running',
      'defer assessment till that range is over',
    ],
  },
  nonsense: ['zebra saxophone volcano', 'asdf qwer zxcv'],
};

const answering =
  (over: Partial<Record<string, string[] | Error | 'unavailable'>> = {}): RecallSearcher =>
  async (store, q) => {
    const planted = over[q];
    if (planted instanceof Error) throw planted;
    if (planted === 'unavailable') return { keys: [], unavailable: 'model refused (503)' };
    if (planted) return { keys: planted };
    if (corpus.nonsense.includes(q)) return { keys: [] };
    return { keys: store === 'memory' ? ['450e36da-aaaa-bbbb'] : ['release-tags'] };
  };

describe('embedding-recall: both served searches find every paraphrase and no nonsense (ISS-2005)', () => {
  it('passes when every paraphrase finds its precedent and nonsense finds nothing (happy)', async () => {
    expect(await runRecallCheck(corpus, answering())).toEqual({
      check: 'embedding-recall',
      ok: true,
      failures: [],
    });
  });

  it('fails on one paraphrase of five that misses its precedent, naming it (c6)', async () => {
    const v = await runRecallCheck(
      corpus,
      answering({ 'defer assessment till that range is over': ['other-row'] }),
    );
    expect(v.failures).toEqual([
      'memory "defer assessment till that range is over" missed 450e36da',
    ]);
  });

  it('fails where an unrelated query matches anything, in either store (c7)', async () => {
    const v = await runRecallCheck(corpus, answering({ 'asdf qwer zxcv': ['release-tags'] }));
    expect(v.ok).toBe(false);
    expect(v.failures).toHaveLength(2);
    expect(v.failures[0]).toBe('knowledge "asdf qwer zxcv" matched release-tags');
  });

  it('never reads a failed request or an unavailable meaning search as an empty answer (c7)', async () => {
    const v = await runRecallCheck(
      corpus,
      answering({
        'zebra saxophone volcano': 'unavailable',
        'asdf qwer zxcv': new Error('503 Service Unavailable'),
      }),
    );
    expect(v.ok).toBe(false);
    expect(v.failures).toContain(
      'memory "zebra saxophone volcano": meaning search unavailable: model refused (503)',
    );
    expect(v.failures).toContain(
      'knowledge "asdf qwer zxcv": the request failed: 503 Service Unavailable',
    );
  });

  it('refuses a corpus whose paraphrase shares a word, or that leaves out a required query (boundary)', async () => {
    const shared = {
      ...corpus,
      knowledge: {
        ...corpus.knowledge,
        paraphrases: [...corpus.knowledge.paraphrases.slice(0, 4), 'tag each release'],
      },
      nonsense: ['zebra saxophone volcano', 'qlorp'],
    };
    const v = await runRecallCheck(shared, answering({ qlorp: [] }));
    expect(v.failures).toEqual([
      'corpus: knowledge paraphrase "tag each release" shares release',
      'corpus: the nonsense queries leave out "asdf qwer zxcv"',
    ]);
  });

  it('takes five paraphrases per search, no fewer (extreme)', () => {
    const four = { ...corpus, memory: { ...corpus.memory, paraphrases: ['a', 'b', 'c', 'd'] } };
    expect(recallCorpusSchema.safeParse(four).success).toBe(false);
    expect(recallCorpusSchema.safeParse(corpus).success).toBe(true);
  });
});
