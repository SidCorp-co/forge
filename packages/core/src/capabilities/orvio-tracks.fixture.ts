// The Orvio store state as its master recorded it in the `orvio-store-tracks` knowledge entry on
// 2026-12-28 (FB-1700): Orvio POS 1.0.3 (versionCode 13) on Play production since 12-01 with 15 on
// internal, and Orvio 1.0.2 (versionCode 6) promoted to Play production on 12-14 23:13 at 100%, outside
// Forge. The App Store row stands in for the TestFlight build the entry names.

import type { StoreTrackState } from '@forge/contracts/store-tracks';

const row = (
  app: string,
  store: StoreTrackState['store'],
  track: StoreTrackState['track'],
  version: string,
  build: string,
  since: string,
  rollout: number | null,
  pub: boolean,
): StoreTrackState => ({
  app,
  store,
  track,
  version,
  build,
  rollout,
  since,
  note: null,
  public: pub,
  writtenVia: 'room',
  updatedAt: '2026-12-28T10:00:00.000Z',
});

export const ORVIO_TRACKS: StoreTrackState[] = [
  row('Orvio', 'app_store', 'testflight', '1.0.2', '6', '2026-12-10T00:00:00.000Z', null, false),
  row('Orvio', 'play', 'production', '1.0.2', '6', '2026-12-14T16:13:00.000Z', 100, true),
  row('Orvio POS', 'play', 'internal', '1.0.4', '15', '2026-12-20T00:00:00.000Z', null, false),
  row('Orvio POS', 'play', 'production', '1.0.3', '13', '2026-12-01T00:00:00.000Z', 100, true),
];
