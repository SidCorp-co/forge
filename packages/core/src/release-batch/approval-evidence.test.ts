// ISS-1769 (FB-1076), ISS-1775: an approval on a project that declares no environment before
// production names none and is accepted (it rests on the commit and the reading); naming one there is
// refused with what to declare. The planted project documents below are the shapes that is about.
// @direct-test-of packages/core/src/release-batch/approval-evidence.ts

import { releaseApprovalRequired } from '@forge/contracts/releases';
import { describe, expect, it } from 'vitest';
import { RefusalError } from '../lib/refusal.js';
import { environmentsOf } from '../project-config/promotion-path.js';
import type { ReleasePath } from '../project-config/release-path.js';
import { evidenceEnvironmentOf, NO_PRE_PRODUCTION_FIX } from './approval-evidence.js';

const PROBE = {
  runtime: [
    {
      type: 'http' as const,
      url: 'https://app.example.test/healthz',
      path: 'commit',
      identifies: 'source' as const,
    },
  ],
};

const production = {
  tier: 'production',
  deploysFrom: 'main',
  deployment: { binding: 'coolify-prod', trigger: 'on-request' },
  verification: PROBE,
};
const staging = {
  tier: 'staging',
  deploysFrom: 'main',
  deployment: { binding: 'coolify-staging', trigger: 'on-land' },
};

// sid-sso as FB-1076 planted it: approval required, production the only environment
const onlyProduction = (required: boolean) => ({
  release: { approval: { required } },
  environments: { production },
});

function pathOf(document: Record<string, unknown>): ReleasePath {
  const production = environmentsOf(document as never).find(
    (e) => e.declaration.tier === 'production',
  );
  return {
    revision: 1,
    document: document as never,
    defaultBranch: 'main',
    production: production ?? null,
    crossing: null,
  };
}

function refusalOf(f: () => unknown): RefusalError {
  try {
    f();
  } catch (e) {
    if (e instanceof RefusalError) return e;
    throw e;
  }
  throw new Error('expected a refusal, got none');
}

describe('the approval evidence environment on a project that requires approval', () => {
  it('plants the FB-1076 document as approval-required, production only', () => {
    expect(releaseApprovalRequired(onlyProduction(true) as never)).toBe(true);
  });

  it('accepts an approval that names no environment, whether or not approval is required', () => {
    expect(evidenceEnvironmentOf(pathOf(onlyProduction(true)), undefined)).toBeNull();
    expect(evidenceEnvironmentOf(pathOf(onlyProduction(false)), undefined)).toBeNull();
  });

  it('refuses an approval that names production, with the config fix', () => {
    const e = refusalOf(() => evidenceEnvironmentOf(pathOf(onlyProduction(true)), 'production'));
    expect(e.refusals[0]?.code).toBe('RELEASE_APPROVAL_EVIDENCE_ENVIRONMENT');
    expect(e.refusals[0]?.detail).toContain('is production itself');
    expect(e.refusals[0]?.detail).toContain('declared: none');
    expect(e.refusals[0]?.detail).toContain(NO_PRE_PRODUCTION_FIX);
    expect(e.refusals[0]?.detail).toContain('declare a pre-production environment');
  });

  it('refuses an environment the project does not declare, naming what to declare', () => {
    const e = refusalOf(() => evidenceEnvironmentOf(pathOf(onlyProduction(true)), 'staging'));
    expect(e.refusals[0]?.code).toBe('RELEASE_APPROVAL_EVIDENCE_ENVIRONMENT');
    expect(e.refusals[0]?.detail).toContain('does not declare');
    expect(e.refusals[0]?.detail).toContain('declare a pre-production environment');
  });

  it('accepts the declared pre-production environment, without the fix text', () => {
    const doc = {
      release: { approval: { required: true } },
      environments: { staging, production },
    };
    expect(evidenceEnvironmentOf(pathOf(doc), 'staging')).toBe('staging');
  });

  it('refuses an unnamed reading once a pre-production environment is declared, without the fix text', () => {
    const doc = {
      release: { approval: { required: true } },
      environments: { staging, production },
    };
    const e = refusalOf(() => evidenceEnvironmentOf(pathOf(doc), undefined));
    expect(e.refusals[0]?.detail).toContain('name the one it was read on');
    expect(e.refusals[0]?.detail).not.toContain(NO_PRE_PRODUCTION_FIX);
  });

  it('refuses an environment the document does not declare, naming the declared ones', () => {
    const doc = {
      release: { approval: { required: true } },
      environments: { staging, production },
    };
    const e = refusalOf(() => evidenceEnvironmentOf(pathOf(doc), 'preview'));
    expect(e.refusals[0]?.detail).toContain('does not declare');
    expect(e.refusals[0]?.detail).toContain('declared: staging');
  });
});
