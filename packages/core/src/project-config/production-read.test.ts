// @direct-test-of packages/core/src/project-config/acting-secrets-schema.ts
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  actingSecretsSchema,
  productionReadFaults,
  productionReadSchema,
} from './acting-secrets-schema.js';

// the two keys the document carries, checked as the document checks them
const doc = z
  .object({
    actingSecrets: actingSecretsSchema.optional(),
    productionRead: productionReadSchema.optional(),
  })
  .superRefine(productionReadFaults);

const RO = 'secret://prod/teamix-ro-dsn';
const declared = [{ secret: RO, readers: ['master', 'runs'] }];
const messages = (input: unknown): string[] => {
  const r = doc.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe('productionRead: the declared production read path (ISS-1780)', () => {
  it('happy: an acting secret the master reads, and a role', () => {
    expect(
      messages({ actingSecrets: declared, productionRead: { secret: RO, role: 'teamix_ro' } }),
    ).toEqual([]);
    expect(messages({})).toEqual([]);
  });

  it('refuses a secret that is not an acting secret of the project, by name', () => {
    const m = messages({
      actingSecrets: declared,
      productionRead: { secret: 'secret://prod/other', role: 'ro' },
    });
    expect(m.join()).toContain('PRODUCTION_READ_SECRET_NOT_ACTING');
    expect(m.join()).toContain('secret://prod/other');
    expect(messages({ productionRead: { secret: RO, role: 'ro' } }).join()).toContain(
      'PRODUCTION_READ_SECRET_NOT_ACTING',
    );
  });

  it('refuses a secret the master is not a reader of', () => {
    const m = messages({
      actingSecrets: [{ secret: RO, readers: ['runs'] }],
      productionRead: { secret: RO, role: 'ro' },
    });
    expect(m.join()).toContain('PRODUCTION_READ_MASTER_NOT_READER');
  });

  it('refuses a malformed secret, an empty or spaced role, and an extra key', () => {
    expect(productionReadSchema.safeParse({ secret: 'prod/x', role: 'ro' }).success).toBe(false);
    expect(productionReadSchema.safeParse({ secret: RO, role: '' }).success).toBe(false);
    expect(productionReadSchema.safeParse({ secret: RO, role: 'a b' }).success).toBe(false);
    expect(productionReadSchema.safeParse({ secret: RO, role: 'ro', value: 'x' }).success).toBe(
      false,
    );
  });
});
