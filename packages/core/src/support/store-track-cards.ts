// The capability card of the store track write (ISS-2341), one act for a room agent (support.store_track)
// and its master (PUT /api/projects/:id/store-tracks, its REST twin in `mcp/twins.ts`). Written from the
// case that made it: Orvio 1.0.2 went to Google Play production on 2026-12-14 in the Play Console, and on
// 2026-12-28 a room agent read only the server releases, took 1.0.2 as unreleased and asked the owner to
// promote it again (FB-1700).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';

export const STORE_TRACK_ACT_CARDS = {
  store_track: {
    purpose: 'Records what a mobile app is on in one store track.',
    situations: [
      {
        when: 'you would say a mobile build is unreleased, or ask anyone to promote one',
        do: "read its store tracks first (support.releases' `storeTracks`, or the Store tracks line of your index): a build on production or release is public, so say it is live and ask no promotion",
        watch:
          'the server releases never say what a store serves: a build promoted in the Play Console or App Store Connect shows in no release',
      },
      {
        when: 'a person says, or a store read shows, a build moved to a track (a release made outside Forge included)',
        do: 'write it with support.store_track { thread, app, store, track, version, since, build?, rollout? }; it replaces what stood on that track',
        for: ['bot'],
      },
      {
        when: 'a build moved to a store track, by your release or by hand outside Forge',
        do: 'PUT /api/projects/:id/store-tracks { app, store, track, version, since, build?, rollout? }',
        for: ['master'],
      },
    ],
    practice: [
      'Tracks: play internal, closed, open, production; app_store testflight, release. A write naming no app, another store or another track is refused by name, nothing written.',
      'It creates, moves or renumbers no server release: the store track and the release line are kept apart.',
    ],
    example: {
      thread: 'w2NZNL75fXT83G3WB',
      app: 'Orvio',
      store: 'play',
      track: 'production',
      version: '1.0.2',
      build: '6',
      rollout: 100,
      since: '2026-12-14T23:13:00+07:00',
    },
    restExample: {
      app: 'Orvio',
      store: 'play',
      track: 'production',
      version: '1.0.2',
      build: '6',
      rollout: 100,
      since: '2026-12-14T23:13:00+07:00',
    },
    // FB-1700, 2026-12-28: Orvio 1.0.2 on Play production since 12-14 was asked to be promoted again
    redFlag:
      'Asking the owner to promote a mobile build from the server releases alone: Orvio 1.0.2 had been on Play production for two weeks.',
    family: 'room.live',
    audience: ['bot', 'master'],
    scenarios: ['a room agent asks the owner to promote a build already on Play production'],
  },
} satisfies Partial<Record<SupportAction, CapabilityCardBody>>;
