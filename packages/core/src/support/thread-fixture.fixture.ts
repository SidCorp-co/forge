// A SYNTHETIC room thread (ISS-1524): every credential, name, number and address below is planted and
// invented, to prove the export masks them. No stored message was read to write it. The replay
// fixtures under `tests/fixtures/room-threads/synthetic-*` are this thread run through the export.

import type { ThreadRow } from './thread-fixture.js';

/** The planted credential (a GitHub-token shape) and personal details the export must mask. */
export const PLANTED = {
  credential: 'ghp_aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bD1fG3hJ5',
  email: 'lan.nguyen.planted@example.com',
  phone: '0912 345 678',
  name: 'Nguyễn Văn Planted', // i18n-allow: a planted Vietnamese name and label, to prove they are masked
  imageName: 'screenshot-of-Nguyễn Văn Planted.png', // i18n-allow: a planted Vietnamese name and label, to prove they are masked
} as const;

const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 9, 0, s));

export const SYNTHETIC_ROWS: ThreadRow[] = [
  {
    kind: 'message_in',
    actorKind: 'member',
    actorKey: 'acct-planted-1',
    tool: null,
    input: {
      text: `Hi, the login page rejects me. My token is ${PLANTED.credential}. Tên: ${PLANTED.name}, mail ${PLANTED.email}, gọi ${PLANTED.phone}.`, // i18n-allow: a planted Vietnamese name and label, to prove they are masked
      images: [
        { name: PLANTED.imageName, mime: 'image/png', ref: '/file-upload/planted-id/shot.png' },
      ],
    },
    externalId: 'chat-msg-planted-1',
    turnId: null,
    createdAt: at(0),
  },
  {
    kind: 'message_in',
    actorKind: 'core',
    actorKey: null,
    tool: null,
    input: { note: `Fact for the agent: the account of ${PLANTED.email} is locked since 08:50.` },
    externalId: 'core-note-planted-1',
    turnId: null,
    createdAt: at(20),
  },
  {
    kind: 'operation',
    actorKind: 'session',
    actorKey: null,
    tool: 'look',
    input: { box: 'box-planted' },
    externalId: null,
    turnId: 'turn-uuid-planted-1',
    createdAt: at(30),
  },
  {
    kind: 'reply',
    actorKind: 'session',
    actorKey: null,
    tool: null,
    input: {
      text: 'Your account is unlocked. The sign-in button is visible again.',
      request: { message: 'chat-msg-planted-1' },
    },
    externalId: 'chat-reply-planted-1',
    turnId: 'turn-uuid-planted-1',
    createdAt: at(45),
  },
];
