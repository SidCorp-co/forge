// @direct-test-of packages/core/src/servers/image-identity.ts
// @direct-test-of packages/core/src/servers/report-shapes.ts
// The images and the dump file a machine reports read whole on the record (ISS-2323, REQ-126 BC-9).
import { describe, expect, it } from 'vitest';
import { withheldObject, withheldText } from './report-shapes.js';

const V = 'Fk12Secret987';

describe('ISS-2323: a rollback record shows the image it kept, and a backup names its file', () => {
  const at = { kind: 'docker', action: 'rollback', field: 'after' };
  const short = 'sha256:cef36607cef3';
  const full = `sha256:${'cef36607'.repeat(8)}`;
  const commit = 'af3e9c1d0e4b5a6978877665544332211fedcba9';

  it.each([
    ['a docker image id cut to 12 hex', { imageId: short }],
    ['a whole image id beside the kept one', { imageId: full, kept: { imageId: full } }],
    [
      'a host-built image tagged by a commit that starts with a letter',
      { image: `w8kc:${commit}` },
    ],
    ['a library image with a word tag', { images: { web: 'nginx:alpine' } }],
    [
      'a container whose name reads as a secret',
      { images: { 'auth-token': `ghcr.io/o/a@${full}` } },
    ],
    ['the pinned ids of the pods', { imageIds: { web: `registry.test:5000/o/a@${full}` } }],
  ])('keeps %s', (_n, object) => {
    expect(withheldObject(object, at)).toEqual(object);
  });

  it('keeps the result line that names the two images', () => {
    for (const line of [
      `api of compose project epod rolled back to the retained image: ${short} -> ${full}`,
      `sso runs kept image ${commit} (${short}), read back from its container`,
      `deployment/web rolled back to the spec recorded 2026-12-19T02:13:52Z (images web=w8kc:${commit}); rollout complete`,
    ]) {
      expect(withheldText(line, { ...at, field: 'result' })).toBe(line);
    }
  });

  it('keeps the dump file name the agent writes, beside its size and sha256', () => {
    const after = {
      file: 'epod-crm_prod-2026-12-19T07-56-00-000Z.dump',
      bytes: 443890232,
      sha256: 'f2'.repeat(32),
      entries: 3537,
    };
    expect(withheldObject(after, { ...at, action: 'backup_db' })).toEqual(after);
  });

  it('names what it withholds under an image field: not an image reference', () => {
    const out = withheldObject(
      { image: `admin:${V}`, images: { web: `the password is ${V}` }, imageId: V },
      at,
    );
    expect(JSON.stringify(out)).not.toContain(V);
    expect(out).toEqual({
      image: '[withheld: docker rollback after, not an image reference]',
      images: { web: '[withheld: docker rollback after, not an image reference]' },
      imageId: '[withheld: docker rollback after, not an image reference]',
    });
  });
});
