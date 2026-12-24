// @direct-test-of packages/core/src/support/upload-pick.ts
// ISS-1512 c3: a chat upload of any type is attached by its place or by its chat-server id; a picture
// too; an upload that is not there, or named two ways, is refused naming what was wrong.
import { describe, expect, it } from 'vitest';
import { fileIdOf, pickUpload } from './upload-pick.js';

const up = (id: string, name: string, mime: string) => ({
  name,
  mime,
  ref: `https://chat.example/file-upload/${id}/${name}`,
});
const held = {
  files: [up('F1', 'plan.docx', 'application/msword'), up('F2', 'sheet.xlsx', 'application/vnd.ms-excel')],
  images: [up('P1', 'shot.png', 'image/png')],
};

describe('which upload an act means', () => {
  it('reads an id out of a ref and nothing out of another shape', () => {
    expect(fileIdOf('https://chat.example/file-upload/abc_-1/x.pdf')).toBe('abc_-1');
    expect(fileIdOf('https://chat.example/elsewhere/x.pdf')).toBeNull();
  });
  it('takes the first file when no selector is named, and file n by place', () => {
    expect(pickUpload('m', held, {})).toMatchObject({ ok: true, upload: { name: 'plan.docx' } });
    expect(pickUpload('m', held, { n: 2 })).toMatchObject({ ok: true, upload: { name: 'sheet.xlsx' } });
  });
  it('takes any type by its id, a picture included', () => {
    expect(pickUpload('m', held, { file: 'F2' })).toMatchObject({ ok: true, upload: { name: 'sheet.xlsx' } });
    expect(pickUpload('m', held, { file: 'P1' })).toMatchObject({ ok: true, upload: { name: 'shot.png' } });
  });
  it('takes a picture by its place among the pictures', () => {
    expect(pickUpload('m', held, { picture: 1 })).toMatchObject({ ok: true, upload: { name: 'shot.png' } });
  });
  it('refuses an id, a place or a picture the message does not carry, naming the valid shape', () => {
    expect(pickUpload('m', held, { file: 'zzz' })).toMatchObject({ ok: false, path: '/file' });
    expect(pickUpload('m', held, { n: 3 })).toMatchObject({ ok: false, path: '/n' });
    expect(pickUpload('m', held, { picture: 2 })).toMatchObject({ ok: false, path: '/picture' });
    expect(pickUpload('m', { files: [], images: [] }, {})).toMatchObject({ ok: false, path: '/n' });
  });
  it('refuses two selectors at once rather than guessing which was meant', () => {
    const r = pickUpload('m', held, { n: 1, file: 'F2' });
    expect(r).toMatchObject({ ok: false, path: '/n' });
  });
});
