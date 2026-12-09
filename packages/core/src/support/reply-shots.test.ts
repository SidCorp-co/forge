import { beforeEach, describe, expect, it, vi } from 'vitest';

// ISS-1717 criterion 23: a reply's shots may name an image upload Forge holds for the room's project,
// beside a look's or a render's picture; any other id, a non-image upload and another project's are
// refused by name and nothing is staged.
const lookRows = vi.fn();
vi.mock('../db/client.js', () => ({
  db: { select: () => ({ from: () => ({ where: async () => lookRows() }) }) },
}));
const loadAttachment = vi.fn();
vi.mock('../uploads/index.js', () => ({ loadAttachment }));
const stagePostImages = vi.fn();
const checkPostImages = vi.fn();
vi.mock('./master-post-images.js', () => ({
  checkPostImages,
  stagePostImages,
  postImagesAfter: vi.fn(),
}));

const { stageReplyShots } = await import('./reply-shots.js');
const room = { id: 'r1', projectId: 'p1', rid: 'rid' } as never;
const A = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  lookRows.mockReset().mockResolvedValue([]);
  loadAttachment.mockReset().mockResolvedValue(null);
  checkPostImages
    .mockReset()
    .mockImplementation(async (_u, _p, items) => ({ ok: true, value: items }));
  stagePostImages
    .mockReset()
    .mockImplementation(async (_r, images) => ({ ok: true, value: { images, fileIds: [] } }));
});

describe('a reply names a picture by an upload of the project', () => {
  it('stages an image upload of an issue, by the target that holds it', async () => {
    loadAttachment.mockImplementation(async (t: string) =>
      t === 'issue' ? { mime: 'image/png' } : null,
    );
    const out = await stageReplyShots(room, 't', [A]);
    expect(out.ok).toBe(true);
    expect(checkPostImages).toHaveBeenCalledWith(null, 'p1', [
      { target: 'issue', attachmentId: A },
    ]);
  });

  it('refuses an upload that is no picture by name, and stages nothing', async () => {
    loadAttachment.mockResolvedValue({ mime: 'application/pdf' });
    const out = await stageReplyShots(room, 't', [A]);
    expect(out).toMatchObject({
      ok: false,
      refusals: [{ code: 'SUPPORT_POST_IMAGE_NOT_AN_IMAGE', path: '/shots/0' }],
    });
    expect(stagePostImages).not.toHaveBeenCalled();
  });

  it('refuses an id that is neither a look picture nor an upload, by name', async () => {
    const out = await stageReplyShots(room, 't', [A]);
    expect(out).toMatchObject({
      ok: false,
      refusals: [{ code: 'SUPPORT_REPLY_SHOT_UNKNOWN', path: '/shots/0' }],
    });
  });

  it("leaves another project's upload to the door's own project check", async () => {
    loadAttachment.mockResolvedValue({ mime: 'image/png' });
    checkPostImages.mockResolvedValue({
      ok: false,
      refusals: [{ code: 'SUPPORT_POST_IMAGE_UNREADABLE', path: '/attachments/0', detail: 'x' }],
    });
    const out = await stageReplyShots(room, 't', [A]);
    expect(out).toMatchObject({
      ok: false,
      refusals: [{ code: 'SUPPORT_POST_IMAGE_UNREADABLE', path: '/shots/0' }],
    });
  });
});
