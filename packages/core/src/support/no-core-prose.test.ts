// @direct-test-of packages/core/src/support/last-resort.ts
// @direct-test-of packages/core/src/support/login-failed.ts
// @direct-test-of packages/core/src/support/account-limit.ts
// @direct-test-of packages/core/src/support/act-deny.ts
// @direct-test-of packages/core/src/assistant/authority-refusal.ts
// @direct-test-of packages/core/src/assistant/turn-compose.ts
// @direct-test-of packages/core/src/assistant/chat-room/turn-inputs.ts
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..');
const SENTENCE = /(['"`])[A-ZÀ-Ỵ][^'"`\n ]*(?: [^'"`\n ]+){4,}[.:?!]\1/u; // i18n-allow: the Vietnamese capitals a sentence opens with
const retiredLines = JSON.parse(
  readFileSync(join(SRC, '../tests/fixtures/retired-room-lines.json'), 'utf8'),
) as { lines: string[] };
const RETIRED = [
  'A product question needs your decision',
  'product questions wait on you in this thread',
  ...retiredLines.lines,
  'LAST_RESORT_LINES',
  'ESCALATION_FALLBACK_REPLY',
];
const POSTERS = /\b(postInThread|postTo|postTechnical|postTopLevel|postForTopLevel)\(|\.deliver\(/;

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
  'assistant/turn-runner.ts':
    "the room agent's screened reply; a held part reaches a room without core's notice",
  'conversations/conversation-agent-bridge.ts':
    "the agent session's screened reply; a failed or held turn posts nothing in a room (settleUnanswered)",
  'assistant/authority-refusal.ts':
    "a chat room hears the agent's screened line or nothing; a web page its refusal by name",
  'widget/turn.ts': "a client site's widget visitor, never a chat room",
};

/** Sentence literals a poster may hold, each by why it is no room prose: a refusal, or a web-only line. */
const EXEMPT_LITERALS: Record<string, string> = {
  'conversations/conversation-agent-bridge.ts:The reply is kept on the Agent session':
    'the held notice, web venues alone: a room goes to settleUnanswered',
};
const exempt = (rel: string, line: string) =>
  Object.keys(EXEMPT_LITERALS).some(
    (k) => k.startsWith(`${rel}:`) && line.includes(k.slice(rel.length + 1)),
  );

const CORE_SENTENCES: Record<string, { builder: string; guard: RegExp }> = {
  'assistant/screened-reply.ts': { builder: 'heldPartNotice(', guard: /if \(args\.chatRoom\)/ },
};

const CODE_AUTHORED: Record<string, RegExp> = {
  'assistant/authority-refusal.ts': /venue\.adapter === 'web'\s*\?\s*refusal\s*\?\s*codeAuthored\(/,
  'assistant/turn-compose.ts': /adapter === 'web'/,
  'assistant/screened-reply.ts': /if \(args\.chatRoom\)/,
  'assistant/web-agent-diversion.ts': /./,
  'conversations/conversation-agent-bridge.ts':
    /meta\.venue\.adapter !== 'web'\) \{\s*await settleUnanswered/,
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

  it('a sentence core composes reaches no chat room: its one caller guards the room, and the room path sets it', () => {
    const builders = sources(SRC).filter((f) => /\bheldPartNotice\(/.test(readFileSync(f, 'utf8')));
    expect(builders.map((f) => f.slice(SRC.length + 1))).toEqual(Object.keys(CORE_SENTENCES));
    for (const [rel, { builder, guard }] of Object.entries(CORE_SENTENCES)) {
      const text = readFileSync(join(SRC, rel), 'utf8');
      const at = text.indexOf(builder, text.indexOf('async function partialReply'));
      expect(
        guard.test(text.slice(0, at)),
        `${rel} composes ${builder} with no room guard before it`,
      ).toBe(true);
    }
    const compose = readFileSync(join(SRC, 'assistant/turn-compose.ts'), 'utf8');
    expect(compose, 'the room reply path does not tell the screen it answers a chat room').toMatch(
      /chatRoom: req\.venue\.adapter !== 'web'/,
    );
  });

  it('a line core wrote reaches no chat room: each caller of codeAuthored is guarded to web, and the chat-room path calls none', () => {
    const writers = sources(SRC)
      .filter((f) => /\bcodeAuthored\(/.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(SRC.length + 1))
      .filter((rel) => rel !== 'conversations/ports.ts');
    expect(writers.filter((rel) => rel.startsWith('assistant/chat-room/'))).toEqual([]);
    expect(writers.filter((rel) => !(rel in CODE_AUTHORED))).toEqual([]);
    for (const rel of writers) {
      const text = readFileSync(join(SRC, rel), 'utf8');
      expect(CODE_AUTHORED[rel]?.test(text), `${rel} writes a line with no web guard`).toBe(true);
    }
    const compose = readFileSync(join(SRC, 'assistant/turn-compose.ts'), 'utf8');
    for (const line of ['return said(refused.message)', 'said(`$' + '{gate.refusal.code}']) {
      const at = compose.indexOf(line);
      expect(at, `turn-compose lost ${line}`).toBeGreaterThan(0);
      expect(compose.slice(Math.max(0, at - 120), at), `${line} is not guarded to web`).toMatch(
        /adapter === 'web'/,
      );
    }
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
          .filter(({ l }) => !/^\s*(\/\/|\*|\/\*)/.test(l) && SENTENCE.test(l) && !exempt(rel, l))
          .map(({ l, at }) => `${at}: ${l.trim().slice(0, 100)}`),
      );
    expect(hits, `a core-written room sentence in a poster:\n${hits.join('\n')}`).toEqual([]);
  });
});
