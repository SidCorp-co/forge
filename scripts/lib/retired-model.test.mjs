// @direct-test-of scripts/check-retired-model.mjs
import { expect, test } from 'vitest';
import { scanSource } from '../check-retired-model.mjs';

const rules = (rel, src) => scanSource(rel, src).map((f) => f.rule);

test('a roomSession block in core source is refused by its rule', () => {
  expect(rules('packages/core/src/support/x.ts', 'const c = { roomSession: {} };')).toEqual([
    'room-session-block',
  ]);
});

test('the contract that refuses roomSession by name may spell it', () => {
  expect(rules('packages/contracts/src/support-channel.ts', 'roomSession: z.never()')).toEqual([]);
});

test('a core file opening a chat stream outside the one loop is a second loop', () => {
  expect(rules('packages/core/src/support/x.ts', 'const r = await openChat(a);')).toEqual([
    'second-agent-loop',
  ]);
});

test('a core file feeding a tool result back is a second loop', () => {
  expect(rules('packages/core/src/support/x.ts', "m.push({ role: 'tool', id });")).toEqual([
    'second-agent-loop',
  ]);
});

test('the one loop and the turns that run through it are not a second loop', () => {
  for (const rel of [
    'packages/core/src/assistant/run-turn-core.ts',
    'packages/core/src/assistant/widget-turn.ts',
    'packages/core/src/steward/turn.ts',
    'packages/core/src/integrations/llm/chat.ts',
  ]) {
    expect(rules(rel, 'const r = await openChat(a); m.push({ role: "tool" });')).toEqual([]);
  }
});
