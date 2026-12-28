// The store track card (ISS-2341), from FB-1700: Orvio 1.0.2 on Play production was asked to be promoted again.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';

/**
 * A store or deploy state no Forge record proves (ISS-2092 c17, FB-1699): Orvio 1.0.2 went public on Play outside
 * Forge, no release row held it, and the room voice read the missing row as unreleased. Served on the system and
 * releases cards, where the agent reads what is live.
 */
export const UNRECORDED_STATE_SITUATION = {
  when: 'you would say an app, build or deploy is unreleased, not out or not live',
  do: 'say it only from a read of this turn (support.system or support.releases, with { app, version } where one was asked: `asked` says whether a release row or store track holds it); where none does, it is unknown, never unreleased: read it where it lives (the store through the project binding, the served version, or the person who holds it) and name where you read it, by name to the owner and the project’s people, in `why` in a users’ room',
  watch: 'a release made outside Forge leaves no row, so a missing row proves nothing',
};

export const STORE_TRACK_ACT_CARDS = {
  store_track: {
    purpose: 'Records what a mobile app is on in one store track.',
    situations: [
      {
        when: 'you would say a mobile build is unreleased, or ask anyone to promote one',
        do: 'read its store tracks first (`storeTracks` in support.system or support.releases, or the Store tracks line of your index): a build on production or release is public, so say it is live and ask no promotion',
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
    redFlag:
      'Asking the owner to promote a mobile build from the server releases alone: Orvio 1.0.2 had been on Play production for two weeks.',
    family: 'room.live',
    audience: ['bot', 'master'],
    scenarios: ['a room agent asks the owner to promote a build already on Play production'],
  },
} satisfies Partial<Record<SupportAction, CapabilityCardBody>>;
