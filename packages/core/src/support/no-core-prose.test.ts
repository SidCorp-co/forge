// Core writes no owner-facing prose (ISS-2228, REQ-143, prompt-is-a-map): every post into a room is
// an agent's or a master's own words, or a structural thread label; a core notice is FACTS handed to
// the agent that writes it (`owner-notice.ts:handOwnerNotice`). This reads the one door's callers.
// @direct-test-of packages/core/src/support/last-resort.ts
// @direct-test-of packages/core/src/support/login-failed.ts
// @direct-test-of packages/core/src/support/account-limit.ts
// @direct-test-of packages/core/src/support/act-deny.ts
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..');
const POSTERS = /\b(postInThread|postTo|postTechnical|postTopLevel|postForTopLevel)\(/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sources(full);
    return /\.ts$/.test(e.name) && !/\.(test|fixture)\.ts$/.test(e.name) ? [full] : [];
  });
}

/** Each file that calls a room-posting door, with why what it posts is no core-written sentence. */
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

/** The files that once posted a sentence core wrote: they hand facts now and may not post at all. */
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
});
