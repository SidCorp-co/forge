// @direct-test-of packages/core/src/project-config/stored-where.ts
// ISS-2092 c16: the lookup's words are found in a stored name however the name is spelled, filler
// names nothing, and an item carrying too few of the words is not a hit.

import { describe, expect, it } from 'vitest';
import { matchedTerms, type StoredItem, termsOf } from './stored-where.js';

const item = (name: string, description: string | null = null): StoredItem => ({
  kind: 'variable',
  name,
  ref: { scheme: 'var', path: name },
  environment: null,
  description,
});

describe('the stored-where lookup words (ISS-2092 c16)', () => {
  it('finds HP HOME in HPHOME_PROD_ADMIN_PASSWORD, and the name spelled whole', () => {
    const v = item('HPHOME_PROD_ADMIN_PASSWORD');
    expect(matchedTerms(termsOf('HP HOME admin password'), v)).toEqual([
      'hp',
      'home',
      'admin',
      'password',
    ]);
    expect(termsOf('HPHOME_PROD_ADMIN_PASSWORD')).toEqual(['hphome', 'prod', 'admin', 'password']);
    expect(matchedTerms(termsOf('hphome-prod-admin-password'), v)).toHaveLength(4);
  });

  it('drops filler and single letters, and keeps each word once', () => {
    expect(termsOf('where is the HP HOME admin password stored? password')).toEqual([
      'hp',
      'home',
      'admin',
      'password',
    ]);
    expect(termsOf('where is it stored')).toEqual([]);
  });

  it('reads the description a testing profile gives a credential', () => {
    const actor = {
      ...item('live/owner', 'testing profile live actor, role org-owner'),
      kind: 'testing-actor' as const,
    };
    expect(matchedTerms(termsOf('org owner login'), actor)).toEqual(['org', 'owner']);
    expect(matchedTerms(termsOf('sentry token'), item('DB_PASSWORD'))).toEqual([]);
  });
});
