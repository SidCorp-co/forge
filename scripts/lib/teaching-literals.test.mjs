// @direct-test-of scripts/check-teaching-literals.mjs
// @direct-test-of .forge/conformance.json

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  judge,
  lowered,
  RULE_GREW,
  RULE_NEW,
  RULE_STALE,
  ruleOf,
  seeded,
  teachingLiteralsOf,
} from './teaching-literals.mjs';

const rule = {
  minChars: 40,
  teachingPaths: /(^|\/)guides\/[^/]+\.ts$/,
  teachingNames: /GUIDE|PROMPT|PERSONA/i,
};
const LONG = 'Always ask the owner before you merge anything that touches billing, then say why.';

describe('teachingLiteralsOf', () => {
  it('counts a long literal in a teaching home, whatever it is named', () => {
    expect(teachingLiteralsOf('core/guides/x.ts', `export const A = '${LONG}';`, rule)).toEqual({
      literals: 1,
      bytes: LONG.length,
    });
  });

  it('counts a long literal named like teaching outside a teaching home, template included', () => {
    const src = `export const ROOM_PERSONA = \`${LONG} \${who}\`;`;
    expect(teachingLiteralsOf('core/support/x.ts', src, rule)?.literals).toBe(1);
  });

  it('leaves a long literal that is neither homed nor named like teaching', () => {
    expect(
      teachingLiteralsOf('core/support/x.ts', `export const SQL = '${LONG}';`, rule),
    ).toBeNull();
  });

  it('leaves a short literal in a teaching home: a refusal is a contract message', () => {
    expect(
      teachingLiteralsOf('core/guides/x.ts', `export const A = 'too short';`, rule),
    ).toBeNull();
  });
});

describe('judge', () => {
  const held = { 'a.ts': { literals: 2, bytes: 900 } };

  it('is clean when the tree equals the baseline', () => {
    expect(judge(held, { 'a.ts': { literals: 2, bytes: 900 } })).toEqual([]);
  });

  it('refuses a file the baseline does not name, by rule', () => {
    expect(
      judge({ ...held, 'new.ts': { literals: 1, bytes: 300 } }, structuredClone(held)),
    ).toEqual([expect.objectContaining({ rule: RULE_NEW, path: 'new.ts' })]);
  });

  it('refuses a named file that grew', () => {
    const faults = judge({ 'a.ts': { literals: 2, bytes: 901 } }, held);
    expect(faults).toEqual([expect.objectContaining({ rule: RULE_GREW, path: 'a.ts' })]);
  });

  it('refuses a baseline that holds more than the tree, so it only falls', () => {
    expect(judge({ 'a.ts': { literals: 1, bytes: 500 } }, held)).toEqual([
      expect.objectContaining({ rule: RULE_STALE, path: 'a.ts' }),
    ]);
    expect(judge({}, held)).toEqual([expect.objectContaining({ rule: RULE_STALE, path: 'a.ts' })]);
  });
});

describe('lowered and seeded', () => {
  it('lowers an entry and drops a file held no more, and never adds or raises', () => {
    const baseline = {
      'a.ts': { literals: 2, bytes: 900 },
      'gone.ts': { literals: 1, bytes: 300 },
    };
    const held = { 'a.ts': { literals: 1, bytes: 500 }, 'new.ts': { literals: 1, bytes: 9999 } };
    expect(lowered(held, baseline)).toEqual({ 'a.ts': { literals: 1, bytes: 500 } });
  });

  it('seeds a copy of what is held', () => {
    const held = { 'a.ts': { literals: 1, bytes: 5 } };
    const seed = seeded(held);
    expect(seed).toEqual(held);
    expect(seed['a.ts']).not.toBe(held['a.ts']);
  });
});

describe('the declared rule reads every kind of served teaching (ISS-2286 c23)', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../../.forge/conformance.json', import.meta.url), 'utf8'),
  );
  const declared = ruleOf(manifest.checkers['teaching-literals']);
  const WORDS = `${LONG} `.repeat(4);
  const src = `export const NOTE = '${WORDS}';`;

  it.each([
    'packages/core/src/support/ops-prompt.ts',
    'packages/core/src/guides/room-reply-shape.ts',
    'packages/core/src/issues/cards.ts',
    'packages/core/src/support/act-cards.ts',
    'packages/core/src/ecosystem/tool.cards.ts',
    'packages/core/src/support/reply-card.ts',
  ])('counts the same words in %s', (path) => {
    expect(teachingLiteralsOf(path, src, declared)?.literals).toBe(1);
  });

  it('counts a card field written in a tool file, and leaves the same words in plain code', () => {
    const card = `export const cards = { d: { purpose: 'p', practice: ['${WORDS}'] } };`;
    expect(teachingLiteralsOf('packages/core/src/boxes/tool.ts', card, declared)?.literals).toBe(1);
    expect(teachingLiteralsOf('packages/core/src/boxes/tool.ts', src, declared)).toBeNull();
  });
});
