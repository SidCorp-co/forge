// ISS-91: a storefront draft is the identity of a storefront-source project only, and the refusals
// that say so name the source and the field, so a git project's draft-only verdicts are never taken.
// @direct-test-of packages/core/src/issues/criteria/storefront-draft.ts

import { describe, expect, it } from 'vitest';
import type { IssueProjectDocument } from '../ports.js';
import {
  corroborationOf,
  environmentFault,
  readSourceDrafts,
  sourceAdmissionFault,
} from './storefront-draft.js';

const doc = (
  type: 'git' | 'storefront' | 'none',
  production = 'production',
): IssueProjectDocument =>
  ({
    environments: { [production]: { tier: 'production' }, preview: { tier: 'preview' } },
    source: { type },
  }) as IssueProjectDocument;

describe('a storefront draft verdict and the project source', () => {
  it.each(['git', 'none'] as const)('refuses a draft on a %s source, naming the source', (type) => {
    const fault = sourceAdmissionFault(3, doc(type));
    expect(fault?.code).toBe('VERDICT_IDENTITY_NOT_ADMISSIBLE');
    expect(fault?.criterion).toBe(3);
    expect(fault?.detail).toContain(`\`${type}\``);
    expect(fault?.detail).toContain('`commit`');
  });

  it('takes a draft on a storefront source, and leaves a missing document to the environment refusal', () => {
    expect(sourceAdmissionFault(3, doc('storefront'))).toBeNull();
    expect(sourceAdmissionFault(3, null)).toBeNull();
    expect(environmentFault(3, null, 'preview')?.code).toBe('VERDICT_ENVIRONMENT_UNKNOWN');
  });

  it('refuses a production-tier and an undeclared environment by name', () => {
    expect(environmentFault(2, doc('storefront'), 'preview')).toBeNull();
    expect(environmentFault(2, doc('storefront'), 'production')?.detail).toContain('production');
    expect(environmentFault(2, doc('storefront'), 'staging')?.detail).toContain('does not declare');
  });

  it('reads a git source as unreadable, so a draft that got in is uncorroborated with the source named', async () => {
    const parts = [{ workflowId: 'wf1', draftVersion: 'v1' }];
    const readings = await readSourceDrafts(doc('git'), ['wf1']);
    const found = corroborationOf(parts, readings);
    expect(found.corroboration).toBe('uncorroborated');
    expect(found.note).toContain('`git`');
  });

  it('corroborates only when the source holds the judged version', () => {
    const parts = [{ workflowId: 'wf1', draftVersion: 'v1' }];
    const read = (draftVersion: string) =>
      new Map([['wf1', { kind: 'read' as const, draftVersion, workflowCode: 'c' }]]);
    expect(corroborationOf(parts, read('v1')).corroboration).toBe('corroborated');
    expect(corroborationOf(parts, read('v2')).corroboration).toBe('uncorroborated');
  });
});
