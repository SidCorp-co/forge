import { describe, expect, it } from 'vitest';
import { declaredIssueSeqs, issueRefPattern } from './commit-owners.js';

const ISS = issueRefPattern(['ISS']);
const declared = (subject: string) => declaredIssueSeqs(subject, ISS, 'staging');

// ISS-1445 (sidpeak FB-845): e45996c9 "merge: ISS-46/47/48 — …" stamped ISS-46 alone, because a
// list of keys was read only as whole keys and the bare numbers after the first were dropped.
describe('declaredIssueSeqs: a key carries the bare numbers `/` joins to it', () => {
  it('reads every issue a subject names under one prefix', () => {
    expect(
      declared(
        'merge: ISS-46/47/48 — dashboard nav labels, turnover chart fix, department rollup (FB-34/35/36)',
      ),
    ).toEqual([46, 47, 48]);
    expect(declared('fix(ui): add the rollup (ISS-46/47)')).toEqual([46, 47]);
    expect(declared('ISS-46/47 and ISS-50: the dashboard')).toEqual([46, 47, 50]);
  });

  it('reads a bare number after any other separator, or one running into text, as no key', () => {
    expect(declared('fix(ui): ISS-12, 3 files tidied')).toEqual([12]);
    expect(declared('fix(ui): ISS-12/3rd pass')).toEqual([12]);
    expect(declared('fix(ui): the chart, see ISS-46/47')).toEqual([]);
  });
});

// ISS-2048 (sid-growth FB-1230): feat(ISS-105), feat(ISS-115) and feat(ISS-118) were refused
// COMMIT_NOT_THIS_ISSUE: the `type(scope):` lead was stripped whole, the key in its scope with it
describe('declaredIssueSeqs: a key in the conventional-commit scope declares the issue', () => {
  it('reads the three sid-growth shapes', () => {
    const growth = issueRefPattern(['ISS', 'SG']);
    const of = (s: string) => declaredIssueSeqs(s, growth, 'main');
    expect(of('feat(ISS-105): the weekly cohort chart')).toEqual([105]);
    expect(of('feat(SG-115): ad spend import')).toEqual([115]);
    expect(of('fix(ISS-118)!: the export keeps its columns (#42)')).toEqual([118]);
  });

  it('still reads a key opening the subject first, and a scope naming no key as none', () => {
    expect(declared('feat(ISS-7): ISS-9 the header')).toEqual([9]);
    expect(declared('feat(core): the header keeps its height')).toEqual([]);
  });
});
