// ISS-2282 c4, c36, c54: who a pause names, as the judge planted it on 0.4.0-dev.1186 and dev.1190.
// @direct-test-of packages/core/src/issues/park-owed.ts
import { describe, expect, it } from 'vitest';
import { parkOwedBy } from './park-owed.js';

const base = {
  awaitsMerge: false,
  prefixes: ['ISS', 'EPOD'],
  ownSeq: 63,
  shipped: new Set<number>(),
};
describe('a pause that names a person is that person’s wait, the owner by name included (ISS-2282)', () => {
  const owner = { userId: 'u-owner', name: 'Chuong Le', handle: 'chuongld' };
  const members = [{ userId: 'u-tuyen', name: 'Tuyen' }];
  const resource = { ...base, waitingKind: 'needs_resource' as const, owner, members };

  it('c54 (a): a resource pause naming the owner by name, or stating a person of that name, is put to the owner', () => {
    const scan = 'chuongld scans the camera once at the device';
    for (const owed of [
      parkOwedBy({ ...resource, needs: scan }),
      parkOwedBy({ ...resource, needs: 'one scan by Chuong Le at the device' }),
      parkOwedBy({ ...resource, needs: scan, waitsOn: { party: 'person', who: 'chuongld' } }),
      parkOwedBy({ ...resource, needs: 'the owner scans the camera once at the device' }),
    ]) {
      expect(owed).toMatchObject({ blockerKind: 'human', askedOfUserId: 'u-owner' });
    }
  });

  it('c36: the OK of a named person who is no member reads as waiting on them, and says no member matches', () => {
    const stated = parkOwedBy({
      ...resource,
      waitingKind: 'needs_decision',
      needs: 'the OK of thanhnh on the node change',
      waitsOn: { party: 'person', who: 'thanhnh' },
    });
    expect(stated).toMatchObject({ blockerKind: 'master_or_peer', waitsOnName: 'thanhnh' });
    expect(stated.because).toContain('no project member');
    const named = parkOwedBy({ ...resource, needs: 'the OK of thanhnh or chuongld' });
    expect(named).toMatchObject({ blockerKind: 'human', askedOfUserId: 'u-owner' });
  });

  it('c4: the sid-sso ISS-21 shape and a stated admin are a person’s, said back by name', () => {
    const iss21 = parkOwedBy({
      ...resource,
      needs: 'An admin sends a real SID invite; the invitee sets a password.',
    });
    expect(iss21).toMatchObject({ blockerKind: 'master_or_peer', waitsOnName: 'the admin' });
    const stated = parkOwedBy({
      ...resource,
      needs: 'x',
      waitsOn: { party: 'person', who: 'an admin' },
    });
    expect(stated).toMatchObject({ waitsOnName: 'an admin' });
    expect(stated.because).toContain('an admin, no project member');
  });

  it('the boundary: a resource naming nobody stays the master’s with no name, and an admin page names nobody', () => {
    for (const needs of [
      'a GitLab token',
      'access to the admin page',
      'the owner is not needed; a token',
    ]) {
      const owed = parkOwedBy({ ...resource, needs });
      expect(owed, needs).toMatchObject({ blockerKind: 'master_or_peer' });
      expect(owed.waitsOnName, needs).toBeUndefined();
    }
  });
});

describe('a person named only in the words, who is no member, is theirs and said back (ISS-2395 c6, c11)', () => {
  const owner = { userId: 'u-owner', name: 'Chuong Le', handle: 'chuongld' };
  const members = [{ userId: 'u-tuyen', name: 'Tuyen' }];
  const facts = { ...base, owner, members, people: ['Tuyen'] };

  it('the judge’s words: a scan by thanhnh and the OK of thanhnh name thanhnh, a resource or a decision', () => {
    for (const [waitingKind, needs] of [
      ['needs_resource', 'thanhnh scans one camera code at the device'],
      ['needs_decision', 'the OK of thanhnh on the node change'],
      ['needs_decision', 'Node change ready. thanhnh must confirm the new node first'],
      ['needs_resource', 'one camera code, once thanhnh scans it at the device'],
    ] as const) {
      const owed = parkOwedBy({ ...facts, waitingKind, needs });
      expect(owed, needs).toMatchObject({ blockerKind: 'master_or_peer', waitsOnName: 'thanhnh' });
      expect(owed.because, needs).toContain('thanhnh, no project member');
    }
  });

  it('the same park in other everyday words, and a capitalised name, name that person (ISS-2432 c4, c6)', () => {
    for (const [needs, who] of [
      ["thanhnh's OK on the node change", 'thanhnh'],
      ['waiting on thanhnh', 'thanhnh'],
      ['thanhnh to approve the node change', 'thanhnh'],
      ['@thanhnh approves', 'thanhnh'],
      ['the OK of Thanhnh', 'Thanhnh'],
      ['Hung scans the camera once at the device', 'Hung'],
      ['a camera scan by hungnv at the device', 'hungnv'],
    ] as const) {
      const owed = parkOwedBy({ ...facts, waitingKind: 'needs_resource', needs });
      expect(owed, needs).toMatchObject({ blockerKind: 'master_or_peer', waitsOnName: who });
      expect(owed.because, needs).toContain(`${who}, no project member`);
    }
  });

  it('an account of the organisation named in the words, by name or handle, is said back the same way', () => {
    const outsiders = [{ name: 'Thanh Nguyen', handle: 'thanhnh' }];
    for (const needs of ['Thanh Nguyen to sign the DPA', 'a signed DPA from Thanhnh']) {
      const owed = parkOwedBy({ ...facts, waitingKind: 'needs_resource', needs, outsiders });
      expect(owed, needs).toMatchObject({ blockerKind: 'master_or_peer' });
      expect(owed.waitsOnName, needs).toMatch(/^(Thanh Nguyen|thanhnh)$/);
    }
  });

  it('the boundary: the owner or a member named beside them still owes it, and common words name nobody', () => {
    expect(
      parkOwedBy({
        ...facts,
        waitingKind: 'needs_decision',
        needs: 'the OK of thanhnh or chuongld',
      }),
    ).toMatchObject({ blockerKind: 'human', askedOfUserId: 'u-owner' });
    expect(
      parkOwedBy({ ...facts, waitingKind: 'needs_resource', needs: 'thanhnh or Tuyen scans it' }),
    ).toMatchObject({ blockerKind: 'human', askedOfUserId: 'u-tuyen' });
    for (const needs of [
      'the OK of the node change',
      'staging must be up again',
      'A GitLab token. The build scans the image',
      'approval from Apple review',
      'waits on staging to deploy',
      'waiting for approval.',
      'waiting on Apple review',
      'a review by the team',
      // the rescue cap's own words: a question word opening the ask is no name given an act
      'Whether to send it back to the driver as it stands, or what to change first',
      'How to verify the build once it is back',
    ]) {
      const owed = parkOwedBy({ ...facts, waitingKind: 'needs_resource', needs });
      expect(owed.waitsOnName, needs).toBeUndefined();
    }
  });
});
