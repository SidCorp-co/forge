// @direct-test-of packages/core/src/store-tracks/judge.ts
// ISS-2341 criterion 5: a store track write naming no app, an unknown store or an unknown track is
// refused by that name, with the valid shape, and a whole write passes. Planted with the Orvio write.

import { describe, expect, it } from 'vitest';
import { judgeStoreTrack } from './judge.js';

const ORVIO = {
  app: 'Orvio',
  store: 'play',
  track: 'production',
  version: '1.0.2',
  build: '6',
  rollout: 100,
  since: '2026-12-14T23:13:00+07:00',
};

const refusedAs = (body: unknown) => {
  const judged = judgeStoreTrack(body);
  if (judged.ok) throw new Error('expected a refusal');
  return judged.refusals;
};

describe('a store track write (ISS-2341)', () => {
  it('takes the Orvio production write whole, and an App Store TestFlight one', () => {
    expect(judgeStoreTrack(ORVIO)).toMatchObject({ ok: true, value: { app: 'Orvio' } });
    expect(
      judgeStoreTrack({ ...ORVIO, store: 'app_store', track: 'testflight', since: '2026-12-10' })
        .ok,
    ).toBe(true);
  });

  it('refuses a write naming no app, or a blank one, by name with the shape', () => {
    for (const app of [undefined, '', '   ']) {
      const [r] = refusedAs({ ...ORVIO, app });
      expect(r).toMatchObject({ code: 'STORE_TRACK_APP_MISSING', path: '/app' });
      expect(r?.detail).toContain('`store` play | app_store');
    }
  });

  it('refuses a store that is neither play nor app_store by name', () => {
    const [r] = refusedAs({ ...ORVIO, store: 'huawei' });
    expect(r).toMatchObject({ code: 'STORE_TRACK_STORE_UNKNOWN', path: '/store' });
    expect(r?.detail).toContain('"huawei"');
  });

  it('refuses a track its store does not have, naming the store’s tracks', () => {
    const [wrongStore] = refusedAs({ ...ORVIO, track: 'testflight' });
    expect(wrongStore).toMatchObject({ code: 'STORE_TRACK_TRACK_UNKNOWN', path: '/track' });
    expect(wrongStore?.detail).toContain('internal, closed, open, production');
    const [unknown] = refusedAs({ ...ORVIO, track: 'beta' });
    expect(unknown?.code).toBe('STORE_TRACK_TRACK_UNKNOWN');
  });

  it('names every fault at once, a rollout past 100 under the request code', () => {
    const codes = refusedAs({ ...ORVIO, app: '', store: 'huawei', rollout: 120 }).map(
      (r) => r.code,
    );
    expect(codes).toEqual(
      expect.arrayContaining([
        'STORE_TRACK_APP_MISSING',
        'STORE_TRACK_STORE_UNKNOWN',
        'BAD_REQUEST',
      ]),
    );
  });
});
