// Whether a release row or store track holds an asked app or version (ISS-2092 c17); else unknown, never unreleased.

import type { StoreTrackState } from '@forge/contracts/store-tracks';

export interface RecordAsked {
  app?: string | undefined;
  version?: string | undefined;
}

interface ReleaseRow {
  version: string;
  state: string;
  name: string | null;
}

const LIVE_SOURCES =
  'read it where it lives (the store through the project binding, the served version, or the person who holds it) and name where you read it';

export const UNRECORDED_SAY = `an app or version in neither releases nor storeTracks has no Forge record (a release made outside Forge leaves none): it is unknown, never unreleased; ${LIVE_SOURCES}`;

export const USERS_UNRECORDED_SAY =
  'what this read does not list may still be out: say you will check, never that it is not out, and check it in the store, the served app, or with the person who holds it';

const NO_RECORD_SAY = `no release row and no store track holds what was asked: say it is unknown, never unreleased; ${LIVE_SOURCES}`;

const versionKey = (v: string) =>
  v
    .trim()
    .toLowerCase()
    .replace(/^v(?=\d)/, '');
const appKey = (a: string) => a.trim().toLowerCase();

export function askedRecord(
  asked: RecordAsked | undefined,
  releases: readonly ReleaseRow[],
  tracks: readonly StoreTrackState[],
  forUsers: boolean,
): Record<string, unknown> | null {
  const app = asked?.app ? appKey(asked.app) : null;
  const version = asked?.version ? versionKey(asked.version) : null;
  if (!app && !version) return null;
  const rows = releases.filter(
    (r) =>
      (version ? versionKey(r.version) === version : false) ||
      (!version && app ? (r.name ?? '').toLowerCase().includes(app) : false),
  );
  const onTracks = tracks.filter(
    (t) =>
      (!app || appKey(t.app) === app) &&
      (!version || versionKey(t.version) === version || (t.build !== null && t.build === version)),
  );
  if (rows.length === 0 && onTracks.length === 0) {
    return {
      recorded: false,
      state: 'unknown',
      say: forUsers ? USERS_UNRECORDED_SAY : NO_RECORD_SAY,
    };
  }
  if (forUsers) {
    return {
      recorded: true,
      released: rows.some((r) => r.state === 'shipped') || onTracks.some((t) => t.public),
    };
  }
  return {
    recorded: true,
    releases: rows.map(({ version: v, state }) => ({ version: v, state })),
    storeTracks: onTracks,
  };
}
