// The image a machine ran, kept or restored, as its report names it (ISS-2323, REQ-126 BC-9): a
// rollback record is only readable if the image reads whole. An image id (`sha256:` cut to 12 hex or
// whole) or a registry reference is an identity, never a value; anything else is named as no image.

import { scrubLogText } from '@forge/observability';

const IMAGE_ID = /^sha256:[a-f0-9]{12,64}$/;
const REFERENCE =
  /^((?:[a-z0-9][a-z0-9.-]{0,253}(?::[0-9]{1,5})?\/)?[a-z0-9][a-z0-9._-]{0,127}(?:\/[a-z0-9][a-z0-9._-]{0,127}){0,5})(?::([A-Za-z0-9_][A-Za-z0-9_.-]{0,127}))?(@sha256:[a-f0-9]{64})?$/;
// a tag on a repository with no registry or namespace: a commit, a version or plain words, so
// `admin:hunter2` is no image
const BARE_TAG = /^(?:[a-f0-9]{7,64}|v?[0-9][a-z0-9._-]*|[a-z]+(?:[-_][a-z0-9.]+)*)$/;
const CREDENTIAL_TAG = /password|passwd|passphrase|secret|token|credential/i;

const generated = (tag: string) =>
  tag.length >= 12 &&
  /^[A-Za-z0-9]+$/.test(tag) &&
  /[a-z]/.test(tag) &&
  /[A-Z]/.test(tag) &&
  /\d/.test(tag);

/** Whether a value a report holds under an image field is the identity of an image. */
export function isImageIdentity(v: string): boolean {
  if (IMAGE_ID.test(v)) return true;
  const m = REFERENCE.exec(v);
  if (!m || scrubLogText(v) !== v) return false;
  const [, repo = '', tag, digest] = m;
  if (tag === undefined) return true;
  if (generated(tag) || CREDENTIAL_TAG.test(tag)) return false;
  return digest !== undefined || /[/.]/.test(repo) || BARE_TAG.test(tag);
}

/** The report keys whose text is an image's identity, and those holding one per container. */
export const IMAGE_KEYS: ReadonlySet<string> = new Set(['image', 'imageId']);
export const IMAGE_MAP_KEYS: ReadonlySet<string> = new Set(['images', 'imageIds']);
