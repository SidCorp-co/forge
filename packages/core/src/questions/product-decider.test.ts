// @direct-test-of ./product-decider.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = {
  decider: null as string | null,
  holders: [] as string[],
  owner: null as string | null,
  orgOwners: [] as string[],
};

vi.mock('../db/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          where: () => ({
            orderBy: async () => state.orgOwners.map((userId) => ({ userId })),
          }),
        }),
      }),
    }),
  },
}));
vi.mock('../permissions/index.js', () => ({
  namedHolders: async () => state.holders.map((id) => ({ id, name: id, kind: 'human' })),
}));
vi.mock('./write.js', () => ({
  refuseQuestion: (code: string, message: string) => Object.assign(new Error(message), { code }),
}));
vi.mock('../project-config/index.js', () => ({
  readProjectDocument: async () => ({
    document: state.decider ? { productDecider: { userId: state.decider } } : {},
  }),
}));
vi.mock('../issues/project-people.js', () => ({
  projectOwnerOf: async () => (state.owner ? { userId: state.owner, name: state.owner } : null),
}));

const { representativeOf } = await import('./product-decider.js');

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (err) {
    return JSON.stringify(err, Object.getOwnPropertyNames(err));
  }
  return 'resolved';
};

beforeEach(() => {
  Object.assign(state, { decider: null, holders: [], owner: null, orgOwners: [] });
});

describe('representativeOf: one person stands for a project group (REQ-137 BC-6)', () => {
  it('is the named product decider first', async () => {
    Object.assign(state, { decider: 'd', holders: ['d', 'o', 'g'], owner: 'o', orgOwners: ['g'] });
    expect(await representativeOf('p')).toEqual({ userId: 'd', via: 'productDecider' });
  });

  it('falls to the project owner where no decider is named', async () => {
    Object.assign(state, { holders: ['o', 'g'], owner: 'o', orgOwners: ['g'] });
    expect(await representativeOf('p')).toEqual({ userId: 'o', via: 'projectOwner' });
  });

  it('falls to the org owner where the project owner holds no write', async () => {
    Object.assign(state, { holders: ['g'], owner: 'o', orgOwners: ['x', 'g'] });
    expect(await representativeOf('p')).toEqual({ userId: 'g', via: 'orgOwner' });
  });

  it('refuses a named decider who holds no write, never passing to the owner', async () => {
    Object.assign(state, { decider: 'd', holders: ['o'], owner: 'o' });
    expect(await codeOf(representativeOf('p'))).toContain('QUESTION_PRODUCT_DECIDER_NOT_MEMBER');
  });

  it('refuses by name where nobody in the chain can be asked', async () => {
    Object.assign(state, { holders: ['z'], owner: 'o', orgOwners: ['g'] });
    expect(await codeOf(representativeOf('p'))).toContain('QUESTION_PRODUCT_DECIDER_UNNAMED');
  });
});
