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
    // the sidcorp-mail ISS-62 words: the owner named beside a non-member is the owner's
    const words = parkOwedBy({ ...resource, needs: 'the OK of thanhnh or chuongld' });
    expect(words).toMatchObject({ blockerKind: 'human', askedOfUserId: 'u-owner' });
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
