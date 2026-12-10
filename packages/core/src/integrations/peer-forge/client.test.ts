// @direct-test-of packages/core/src/integrations/peer-forge/client.ts

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  listPeerComments,
  listPeerIssueAttachments,
  type PeerAttachment,
  type PeerForge,
  readPeerAttachmentBytes,
} from './index.js';

const PEER: PeerForge = { baseUrl: 'https://beta.example.test', token: 'secret-token-value' };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('listPeerComments (ISS-1743)', () => {
  it('reads each comment with its author, time, text and files, replies flattened after it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          items: [
            {
              id: 'cmt-1',
              body: 'Mockup attached.',
              author: { type: 'user', id: 'u1', displayName: 'Decider', isAgent: false },
              createdAt: '2026-11-02T09:30:00.000Z',
              attachments: [
                {
                  id: 'att-1',
                  name: 'mockup.png',
                  mime: 'image/png',
                  size: 4,
                  url: '/api/comments/attachments/att-1',
                },
              ],
              replies: [
                {
                  id: 'cmt-2',
                  body: 'Thanks.',
                  createdAt: '2026-11-02T10:00:00.000Z',
                  attachments: [],
                },
              ],
            },
          ],
          nextCursor: null,
        }),
      ),
    );
    const got = await listPeerComments(PEER, 'beta-issue-1');

    expect(got.ok).toBe(true);
    if (!got.ok) return;
    expect(got.value.map((c) => c.id)).toEqual(['cmt-1', 'cmt-2']);
    expect(got.value[0]).toMatchObject({ body: 'Mockup attached.', authorName: 'Decider' });
    expect(got.value[0]?.createdAt?.toISOString()).toBe('2026-11-02T09:30:00.000Z');
    expect(got.value[0]?.attachments).toEqual([
      {
        id: 'att-1',
        name: 'mockup.png',
        mime: 'image/png',
        size: 4,
        url: '/api/comments/attachments/att-1',
      },
    ]);
    expect(got.value[1]?.authorName).toBeNull();
  });

  it('refuses by name a comment attachment it cannot read, rather than copying a partial file', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json([{ id: 'cmt-1', body: 'x', attachments: [{ id: 'att-1', name: 'a.png' }] }]),
      ),
    );
    const got = await listPeerComments(PEER, 'beta-issue-1');
    expect(got.ok).toBe(false);
    if (got.ok) return;
    expect(got.refusal.code).toBe('PEER_FORGE_SHAPE');
  });
});

describe('listPeerIssueAttachments (ISS-1743)', () => {
  it('reads the files on the issue itself', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json([
          {
            id: 'att-9',
            name: 'spec.pdf',
            mime: 'application/pdf',
            size: 10,
            url: '/api/attachments/att-9/download',
          },
        ]),
      ),
    );
    const got = await listPeerIssueAttachments(PEER, 'beta-issue-1');
    expect(got.ok && got.value.map((a) => a.name)).toEqual(['spec.pdf']);
  });
});

describe('readPeerAttachmentBytes (ISS-1743)', () => {
  const file: PeerAttachment = {
    id: 'att-1',
    name: 'mockup.png',
    mime: 'image/png',
    size: 4,
    url: '/api/comments/attachments/att-1',
  };

  it('reads the bytes from the peer route the file names', async () => {
    const fetchMock = vi.fn(
      async (_input: string | URL, _init?: RequestInit) =>
        new Response(Buffer.from('PNG!'), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const got = await readPeerAttachmentBytes(PEER, file, 1024);

    expect(got.ok && got.value.toString()).toBe('PNG!');
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      'https://beta.example.test/api/comments/attachments/att-1',
    );
  });

  it('refuses a file over the cap without fetching it (boundary: size equal to the cap is read)', async () => {
    const fetchMock = vi.fn(async () => new Response(Buffer.from('PNG!'), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const over = await readPeerAttachmentBytes(PEER, { ...file, size: 1025 }, 1024);
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.refusal.code).toBe('PEER_FORGE_ATTACHMENT_TOO_LARGE');
    expect(fetchMock).not.toHaveBeenCalled();

    const equal = await readPeerAttachmentBytes(PEER, { ...file, size: 1024 }, 1024);
    expect(equal.ok).toBe(true);
  });

  it('refuses a path that is not the peer API route, without fetching it', async () => {
    const fetchMock = vi.fn(async () => new Response(Buffer.from('x'), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const got = await readPeerAttachmentBytes(
      PEER,
      { ...file, url: 'https://elsewhere.example/x' },
      1024,
    );
    expect(got.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports a peer refusal with its status, and never the token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 503 })),
    );
    const got = await readPeerAttachmentBytes(PEER, file, 1024);
    expect(got.ok).toBe(false);
    if (got.ok) return;
    expect(got.refusal.code).toBe('PEER_FORGE_HTTP_503');
    expect(JSON.stringify(got.refusal)).not.toContain('secret-token-value');
  });
});
