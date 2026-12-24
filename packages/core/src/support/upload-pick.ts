// Which upload of a member's message an act means (ISS-1512, criterion 3): by its place among the
// non-picture files (`n`), by the chat server's id for it (`file`, any type, a picture included), or by
// its place among the pictures (`picture`). One selector at a time; no selector is the first file. Pure:
// the act maps a refusal here to its named code.

export interface PickableUpload {
  name: string;
  mime: string;
  size?: number;
  ref: string;
}

export interface UploadSelector {
  n?: number | undefined;
  file?: string | undefined;
  picture?: number | undefined;
}

export type UploadPick =
  | { ok: true; upload: PickableUpload; place: string }
  | { ok: false; path: '/n' | '/file' | '/picture'; why: string };

/** The chat server's id inside an upload's ref (`/file-upload/<id>/<name>`), or null for a ref of another shape. */
export const fileIdOf = (ref: string): string | null =>
  /\/file-upload\/([A-Za-z0-9_-]+)\//.exec(ref)?.[1] ?? null;

export function pickUpload(
  message: string,
  held: { files: readonly PickableUpload[]; images: readonly PickableUpload[] },
  by: UploadSelector,
): UploadPick {
  const named = [by.n, by.file, by.picture].filter((v) => v !== undefined).length;
  if (named > 1) {
    return {
      ok: false,
      path: '/n',
      why: 'name one upload one way: `n` (a file), `file` (its id) or `picture` (a picture), never two',
    };
  }
  if (by.file !== undefined) {
    const hit = [...held.files, ...held.images].find((u) => fileIdOf(u.ref) === by.file);
    return hit
      ? { ok: true, upload: hit, place: `file ${by.file}` }
      : {
          ok: false,
          path: '/file',
          why: `message ${message} carries no upload with id ${by.file}; its uploads are ${
            [...held.files, ...held.images].map((u) => fileIdOf(u.ref)).filter(Boolean).join(', ') ||
            'none'
          }`,
        };
  }
  if (by.picture !== undefined) {
    const hit = held.images[by.picture - 1];
    return hit
      ? { ok: true, upload: hit, place: `picture ${by.picture}` }
      : {
          ok: false,
          path: '/picture',
          why:
            held.images.length === 0
              ? `message ${message} carries no picture`
              : `message ${message} carries ${held.images.length} picture(s); picture is 1..${held.images.length}`,
        };
  }
  const n = by.n ?? 1;
  const hit = held.files[n - 1];
  if (hit) return { ok: true, upload: hit, place: `file ${n}` };
  return {
    ok: false,
    path: '/n',
    why:
      held.files.length === 0
        ? `message ${message} carries no file besides pictures; a picture is attached with \`picture\` or its \`file\` id`
        : `message ${message} carries ${held.files.length} file(s); n is 1..${held.files.length}`,
  };
}
