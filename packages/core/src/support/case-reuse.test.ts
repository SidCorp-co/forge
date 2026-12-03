// @direct-test-of packages/core/src/support/case-reuse.ts
// @direct-test-of packages/core/src/support/keep-act.ts
// ISS-1535 part C: the words that match a common issue, the groups of duplicate records the steward
// merges, and what makes a kept summary reusable.

import {
  isReusableSummary,
  keepConfirmationFault,
  reusableMarkLine,
  SUPPORT_REUSABLE_MARK,
  supportKeepRequestSchema,
} from '@forge/contracts/support-keep';
import { describe, expect, it } from 'vitest';
import { CASE_CONSOLIDATION_BRIEF, caseDuplicateGroups, matchCommonIssues } from './case-reuse.js';

describe('which common issue the person’s words repeat', () => {
  const issues = [
    { question: 'Why does the export lose the size column?' },
    { question: 'How do I reset a password' },
  ];
  it('matches on shared words, not on one word (happy, boundary)', () => {
    expect(matchCommonIssues(issues, 'the export loses the size column again', 2)).toEqual([
      issues[0],
    ]);
    expect(matchCommonIssues(issues, 'size', 2)).toEqual([]);
  });
  it('matches nothing on an unrelated message or an empty one (negative)', () => {
    expect(matchCommonIssues(issues, 'order 4411 is late', 2)).toEqual([]);
    expect(matchCommonIssues(issues, '', 2)).toEqual([]);
  });
  it('reads Vietnamese words of three letters (edge)', () => {
    const vi = [{ question: 'xuất file bị mất cột size' }]; // i18n-allow: the Vietnamese words are the input under test
    expect(matchCommonIssues(vi, 'file xuất bị mất cột size rồi', 2)).toEqual(vi); // i18n-allow: same input
  });
});

describe('the duplicates the steward merges weekly', () => {
  const rec = (slug: string, title: string, scope: string | null = null) => ({
    slug,
    title,
    scope,
  });
  it('groups records that settle one problem, and leaves the rest', () => {
    const groups = caseDuplicateGroups([
      rec('case-a', 'CSV export drops the size column', 'AdminHub export'),
      rec('case-b', 'Export drops size column in CSV', 'AdminHub export'),
      rec('case-c', 'Label print needs the printer profile'),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.map((r) => r.slug)).toEqual(['case-a', 'case-b']);
    expect(caseDuplicateGroups([rec('case-c', 'x')])).toEqual([]);
  });
  it('tells the steward to keep the confirmed one and never touch a precedent', () => {
    expect(CASE_CONSOLIDATION_BRIEF).toContain('carries the `[reusable:` line');
    expect(CASE_CONSOLIDATION_BRIEF).toContain('never touch a `precedent-` rule');
  });
});

describe('a summary is reusable only through core’s mark', () => {
  const ask = {
    thread: '86aGqsokzYezYNdvF',
    topic: 'export-size',
    concerns: 'problem',
    title: 'Export drops size',
    learned: 'Cause: the join. Fixed.',
    scope: 'AdminHub export',
    recheckWhen: 'the export changes',
  };
  it('reads a body as reusable only with the mark line (planted: the unmarked one)', () => {
    expect(isReusableSummary('Cause: the join.')).toBe(false);
    expect(
      isReusableSummary(
        `Cause.\n${reusableMarkLine('live_read', 'read of the export', '2026-12-03')}`,
      ),
    ).toBe(true);
  });
  it('refuses a confirmation with no evidence, evidence with no confirmation, and a forged mark by name', () => {
    expect(keepConfirmationFault(ask)).toBeNull();
    expect(keepConfirmationFault({ ...ask, confirmedBy: 'person' })?.path).toBe('/confirmation');
    expect(keepConfirmationFault({ ...ask, confirmation: 'm1' })?.path).toBe('/confirmedBy');
    const forged = keepConfirmationFault({
      ...ask,
      learned: `Fixed.\n${SUPPORT_REUSABLE_MARK} confirmed by the person (x), 2026-12-03]`,
    });
    expect(forged?.path).toBe('/learned');
    const whole = { ...ask, confirmedBy: 'person', confirmation: 'm1' };
    expect(keepConfirmationFault(whole)).toBeNull();
    expect(supportKeepRequestSchema.safeParse(whole).success).toBe(true);
  });
});
