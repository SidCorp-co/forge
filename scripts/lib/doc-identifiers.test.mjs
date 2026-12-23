// @direct-test-of scripts/lib/doc-identifiers.mjs
// @direct-test-of scripts/check-doc-citations.mjs

import { describe, expect, it } from 'vitest';
import { citationsIn } from '../check-doc-citations.mjs';
import {
  holdsNames,
  identifiersIn,
  judgeIdentifiers,
  namesMigrationsHold,
  wordsOf,
} from './doc-identifiers.mjs';

const names = (text) => identifiersIn('docs/a.md', text).map((i) => i.name);

function goneIn(doc, code, sql = []) {
  const read = citationsIn('docs/a.md', doc);
  const words = wordsOf(code);
  const made = namesMigrationsHold(sql);
  return judgeIdentifiers(
    read.identifiers,
    (n) => words.has(n) || made.has(n),
    (_rel, token) => read.excusedNames.has(token),
  ).map((i) => `${i.line} ${i.name}`);
}

describe('a bare identifier a document names (ISS-2030)', () => {
  it('is gone when no code holds it: the sentence the 0.4.0-dev.1132 judge found', () => {
    const doc = 'the board\nshows a row nothing holds as No check-in, with `lastCheckInAt` from it';
    expect(goneIn(doc, ['const lastHeartbeatAt = 1;'])).toEqual(['2 lastCheckInAt']);
    expect(goneIn(doc, ['row.lastCheckInAt = 1;'])).toEqual([]);
  });

  it('is not held by a test, which spells the names that went to say they went', () => {
    expect(holdsNames('packages/core/src/masters/read.ts')).toBe(true);
    for (const path of ['scripts/lib/doc-identifiers.test.mjs', 'packages/web-v2/src/a.test.tsx']) {
      expect(holdsNames(path)).toBe(false);
    }
  });

  it('is read part by part where dotted, and with or without its call', () => {
    expect(names('`issues.merged_at` and `boxDemand()`')).toEqual(['merged_at', 'boxDemand']);
  });

  it('is not a plain word, a hyphenated name, a path or a fenced block', () => {
    expect(names('`held` `teaching-literals` `src/runSlots.ts` `a b_c`')).toEqual([]);
    expect(goneIn('```ts\nconst `goneName` = 1;\n```\n', ['x'])).toEqual([]);
  });

  it('is never held by a part of a longer word', () => {
    expect(goneIn('`checkIn`', ['lastcheckIn checkInAt'])).toEqual(['1 checkIn']);
  });

  it('is excused through its document by a marker naming it, and no other name with it', () => {
    const doc =
      '<!-- doc-citation: unchecked `pgEnum` — the library names it -->\n\n\n\n\n\nno `pgEnum`, no `oldName`';
    expect(goneIn(doc, ['x'])).toEqual(['7 oldName']);
  });
});

describe('the names only a migration holds', () => {
  const guard = 'CREATE OR REPLACE FUNCTION "guard_status"() RETURNS trigger';

  it('are its standing functions and triggers and the refusals one raises', () => {
    const raise = "RAISE EXCEPTION 'ROWS_LEFT: %', n;";
    expect([...namesMigrationsHold([guard, raise])]).toEqual(['guard_status', 'ROWS_LEFT']);
  });

  it('are never a function a later migration dropped, or the old name of a renamed trigger', () => {
    expect([...namesMigrationsHold([guard, 'DROP FUNCTION IF EXISTS guard_status();'])]).toEqual(
      [],
    );
    const renamed = 'ALTER TRIGGER old_trg ON "issues" RENAME TO new_trg;';
    expect([...namesMigrationsHold(['CREATE TRIGGER old_trg BEFORE', renamed])]).toEqual([
      'new_trg',
    ]);
  });

  it('are never a column, whose table the drizzle schema declares while it stands', () => {
    const column = 'ALTER TABLE "device_skills" ADD COLUMN "observed_sha" text;';
    expect(goneIn('see `observed_sha`', ['x'], [column])).toEqual(['1 observed_sha']);
  });
});
