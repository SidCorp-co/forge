import { beforeEach, describe, expect, it, vi } from 'vitest';

const inserted: unknown[] = [];
vi.mock('../db/client.js', () => ({
  db: { insert: () => ({ values: async (row: unknown) => void inserted.push(row) }) },
}));

import {
  openActSettlement,
  type PatScope,
  runWithPatScope,
  settleActs,
} from '../credentials/pat-scope.js';
import { recordProductionAct } from './production-acts.js';

const act = {
  projectId: 'p',
  tier: 'production' as const,
  act: 'configure' as const,
  door: 'testing-profile.write',
  resource: { kind: 'testing-profile', name: 'prod' },
};
const scope = (): PatScope => ({ projectIds: ['p'], tokenId: 't1', userId: 'u1', agency: 'agent' });

beforeEach(() => {
  inserted.length = 0;
});

describe('an agent act on production is recorded where the approval stood (ISS-2418 c2)', () => {
  it('records an agent act on production with its token, and none by a person or below production', async () => {
    await runWithPatScope(scope(), async () => {
      expect(await recordProductionAct(act)).toBe(true);
      expect(await recordProductionAct({ ...act, tier: 'staging' })).toBe(false);
    });
    expect(await recordProductionAct({ ...act, agency: 'human', userId: 'u2' })).toBe(false);
    expect(inserted).toEqual([expect.objectContaining({ actorId: 'u1', tokenId: 't1' })]);
  });

  it('records a person’s own act only at a door that asks it, naming a signed-in session as its credential', async () => {
    const person = { ...act, agency: 'human', userId: 'u2' };
    expect(await recordProductionAct({ ...person, personAct: true })).toBe(true);
    expect(await recordProductionAct({ ...person, personAct: true, tier: 'staging' })).toBe(false);
    expect(inserted).toEqual([
      expect.objectContaining({
        actorId: 'u2',
        agency: 'human',
        tokenId: null,
        detail: { credential: 'signed-in session' },
      }),
    ]);
  });

  it('refuses a detail key that could carry a value, writing nothing', async () => {
    await expect(
      recordProductionAct({ ...act, agency: 'agent', userId: 'u1', detail: { value: 'x' } }),
    ).rejects.toThrow(/takes no value/);
    expect(inserted).toEqual([]);
  });

  it('records one act once per request, and only when the request made it', async () => {
    const made = scope();
    openActSettlement(made);
    await runWithPatScope(made, async () => {
      await recordProductionAct({ ...act, detail: { ref: 'secret://test/prod-owner' } });
      await recordProductionAct({
        ...act,
        door: 'secret.write',
        detail: { ref: 'secret://test/prod-owner' },
      });
    });
    expect(inserted).toEqual([]);
    await settleActs(made, true);
    expect(inserted).toHaveLength(1);
    const refused = scope();
    openActSettlement(refused);
    await runWithPatScope(refused, () => recordProductionAct(act));
    await settleActs(refused, false);
    expect(inserted).toHaveLength(1);
  });
});
