// @direct-test-of packages/core/src/support/last-resort.ts
// @direct-test-of packages/core/src/support/login-failed.ts
// @direct-test-of packages/core/src/support/account-limit.ts
// @direct-test-of packages/core/src/support/act-deny.ts
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..');
const SENTENCE = /(['"`])[A-ZÀ-Ỵ][^'"`\n ]*(?: [^'"`\n ]+){4,}[.:?!]\1/u; // i18n-allow: the Vietnamese capitals a sentence opens with
const RETIRED = [
  'A product question needs your decision',
  'product questions wait on you in this thread',
  'Trợ lý hiện chưa hoạt động. Tin nhắn', // i18n-allow: the retired offline line (ISS-2111 c16)
  'Trợ lý gặp sự cố nên chưa trả lời', // i18n-allow: the retired turn-failed line (ISS-2111 c16)
  'Trợ lý đang gặp sự cố nên chưa trả lời', // i18n-allow: the retired still-queued line (ISS-2111 c16)
  'chưa đối chiếu được số liệu dự án', // i18n-allow: the retired escalation fallback (ISS-2111 c16)
  'LAST_RESORT_LINES',
  'ESCALATION_FALLBACK_REPLY',
];
const POSTERS = /\b(postInThread|postTo|postTechnical|postTopLevel|postForTopLevel)\(/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sources(full);
    return /\.ts$/.test(e.name) && !/\.(test|fixture)\.ts$/.test(e.name) ? [full] : [];
  });
}

const REVIEWED: Record<string, string> = {
  'support/thread.ts': 'the one door itself (postInThread, postForTopLevel, postTopLevel)',
  'support/technical-channel.ts': 'the destination door: an agent line carries its screen proof',
  'support/master-voice-post.ts': "a master's own words, verbatim",
  'support/master-post.ts': "a master's screened words",
  'support/checks.ts': "the channel agent's screened finding",
  'support/channel.ts': "the channel agent's screened routing line",
  'support/service.ts': "the room agent's screened reply",
  'support/report-post.ts': "a master's screened report",
  'support/one-voice.ts': "a master's screened post",
  'support/wait-reminder-post.ts': "the agent's screened reminder result, posted under its proof",
  'support/product-decider-delivery.ts': "the asker's own question words, no heading of core's",
  'support/project-thread.ts': 'a structural thread opener: the project name, no sentence',
  'support/report-thread.ts': 'a structural thread opener for reports',
};

const HAND_FACTS = [
  'support/last-resort.ts',
  'support/login-failed.ts',
  'support/account-limit.ts',
  'support/act-deny.ts',
];

describe('no non-master caller of a room-posting door passes a core-written literal', () => {
  const callers = sources(SRC)
    .filter((f) => POSTERS.test(readFileSync(f, 'utf8')))
    .map((f) => f.slice(SRC.length + 1));

  it('every caller is reviewed: a new one names why its text is not core prose, or hands facts', () => {
    const unreviewed = callers.filter((f) => !(f in REVIEWED));
    expect(unreviewed, `unreviewed room posters: ${unreviewed.join(', ')}`).toEqual([]);
  });

  it('the notices core used to write are facts handed to the agent, never a post', () => {
    for (const file of HAND_FACTS) {
      expect(callers, `${file} posts into a room again`).not.toContain(file);
      const text = readFileSync(join(SRC, file), 'utf8');
      expect(text, `${file} lost its fact hand-over`).toMatch(/handOwnerNotice|support\.technical/);
    }
  });

  it('no retired room sentence is back, and no poster holds a sentence literal of its own', () => {
    for (const f of sources(SRC)) {
      const text = readFileSync(f, 'utf8');
      for (const r of RETIRED) expect(text, `${f} says "${r}" in a room again`).not.toContain(r);
    }
    const hits = callers
      .filter((rel) => rel !== 'support/thread.ts')
      .flatMap((rel) =>
        readFileSync(join(SRC, rel), 'utf8')
          .split('\n')
          .map((l, i) => ({ l, at: `${rel}:${i + 1}` }))
          .filter(({ l }) => !/^\s*(\/\/|\*|\/\*)/.test(l) && SENTENCE.test(l))
          .map(({ l, at }) => `${at}: ${l.trim().slice(0, 100)}`),
      );
    expect(hits, `a core-written room sentence in a poster:\n${hits.join('\n')}`).toEqual([]);
  });
});
