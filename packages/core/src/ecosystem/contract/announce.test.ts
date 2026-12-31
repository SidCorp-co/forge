// ISS-1135 (FB-580): a breaking approval files a consumer's upgrade item only where a breaking entry
// reaches what its links record. Planted red first: on admin-api-v1 14.0.0, which broke only an
// operation catalog-api never calls, the approval filed catalog-api an item all the same.
//
// @direct-test-of packages/core/src/ecosystem/contract/announce.ts

import { describe, expect, it, vi } from 'vitest';

vi.mock('../../db/client.js', () => ({ db: {} }));
const emitted: { type: string; payload: { consumerIds?: string[] } }[] = [];
vi.mock('../../outbox/index.js', () => ({
  emitEvent: async (_tx: unknown, type: string, payload: { consumerIds?: string[] }) => {
    emitted.push({ type, payload });
  },
}));
const CONSUMERS = [
  { consumerId: 'catalog-api', consumerSlug: 'catalog-api', contractSlug: 'admin-api-v1' },
];
vi.mock('../../lib/data-egress.js', () => ({ dataPolicyOf: async () => 'off' }));
vi.mock('../interface-store.js', () => ({ consumersOf: async () => CONSUMERS }));
const SITE = { operation: 'GET /api/v1/product-types', path: 'src/admin/types.ts', line: 12 };
vi.mock('../link-store.js', () => ({
  linksWhere: async (_tx: unknown, q: { consumerId: string }) => [
    { id: q.consumerId, providerProjectId: 'admin', contractSlug: 'admin-api-v1' },
  ],
}));
// the third consumer's link calls only an operation the breaking entry leaves alone
vi.mock('../link-service.js', () => ({
  impactLink: (row: { id: string }) => ({
    id: row.id,
    consumer: row.id,
    module: 'src/admin',
    pinnedVersion: '13.0.0',
    callSites: row.id === 'search-api' ? [{ ...SITE, operation: 'GET /api/v1/stores' }] : [SITE],
    fieldsUsed: [],
    outsideContract: [],
  }),
}));
const filed: { consumerId: string; weighed: { lead: string; entries: readonly string[] } }[] = [];
// a twin for one consumer and version is the one already filed, as `fileContractChangeIn`'s key makes it
vi.mock('../../feedback/index.js', () => ({
  fileContractChangeIn: async (_tx: unknown, f: (typeof filed)[number]) => {
    const twin = filed.findIndex((x) => x.consumerId === f.consumerId);
    if (twin >= 0) return { id: `fb-${twin + 1}`, created: false };
    filed.push(f);
    return { id: `fb-${filed.length}`, created: true };
  },
}));

const { announceApprovedIn, fileBreakingIn } = await import('./announce.js');

const approved = (element: string) =>
  ({
    provider: { id: 'admin', slug: 'admin' },
    versioning: 'semver',
    noticeDays: 30,
    filer: { userId: 'u1', agency: 'human' },
    version: {
      contractSlug: 'admin-api-v1',
      version: '14.0.0',
      decidedAt: new Date('2026-11-06T00:00:00Z'),
      document: {
        diff: {
          classification: 'breaking',
          changes: [
            { element, level: 'breaking', kind: 'removed', text: `${element} was removed` },
          ],
        },
      },
    },
  }) as never;

describe('a breaking approval weighs each consumer before it files', () => {
  it('files nothing where the breaking entry is an operation the link never calls', async () => {
    filed.length = 0;
    expect(await fileBreakingIn({} as never, approved('DELETE /api/v1/stores/{id}'))).toEqual([]);
    expect(filed).toEqual([]);
  });

  it('files one naming the entry and the recorded call site it reaches', async () => {
    filed.length = 0;
    expect(await fileBreakingIn({} as never, approved('GET /api/v1/product-types'))).toEqual([
      'fb-1',
    ]);
    expect(filed[0]?.weighed.entries).toEqual([
      'GET /api/v1/product-types: GET /api/v1/product-types was removed (reaches GET /api/v1/product-types at src/admin/types.ts:12)',
    ]);
  });
});

// ISS-2397 c10 (ISS-61 c6): one contract_change item per consumer a breaking version reaches, none
// twice, and every consumer of the contract told by the approval's notice
describe('a breaking version across several consumers', () => {
  it('files one item for each consumer it reaches, none for one it does not, and none twice', async () => {
    filed.length = 0;
    emitted.length = 0;
    CONSUMERS.push(
      { consumerId: 'orders-api', consumerSlug: 'orders-api', contractSlug: 'admin-api-v1' },
      { consumerId: 'search-api', consumerSlug: 'search-api', contractSlug: 'admin-api-v1' },
    );
    const version = approved('GET /api/v1/product-types');
    expect(await fileBreakingIn({} as never, version)).toEqual(['fb-1', 'fb-2']);
    expect(filed.map((f) => f.consumerId)).toEqual(['catalog-api', 'orders-api']);
    expect(await fileBreakingIn({} as never, version)).toEqual([]);
    expect(filed).toHaveLength(2);
    await announceApprovedIn({} as never, version);
    expect(emitted).toEqual([
      expect.objectContaining({
        type: 'contract.versionApproved',
        payload: expect.objectContaining({
          consumerIds: ['catalog-api', 'orders-api', 'search-api'],
        }),
      }),
    ]);
    CONSUMERS.splice(1);
  });
});
