// @direct-test-of packages/core/src/beta-port/carry.ts

import { describe, expect, it } from 'vitest';
import type { PeerAnswer, PeerAttachment, PeerComment } from '../integrations/peer-forge/index.js';
import { type CopyDeps, type CopyTarget, copiedCommentText, copyBetaIssue } from './carry.js';

const BETA = { betaIssueId: 'beta-issue-623', betaKey: 'ISS-623' };
const FEEDBACK: CopyTarget = { kind: 'feedback', projectId: 'dev-project', itemId: 'fb-item' };
const UPLOADER = 'twin-owner';

const ok = <T>(value: T): PeerAnswer<T> => ({ ok: true, value });
const refused = <T>(code: string, detail: string): PeerAnswer<T> => ({
  ok: false,
  refusal: { code, status: 503, detail },
});

const mockup: PeerAttachment = {
  id: 'att-mockup',
  name: 'mockup.png',
  mime: 'image/png',
  size: 4,
  url: '/api/comments/attachments/att-mockup',
};
const spec: PeerAttachment = {
  id: 'att-spec',
  name: 'spec.pdf',
  mime: 'application/pdf',
  size: 4,
  url: '/api/attachments/att-spec/download',
};

/** A beta comment by the decider, with the mockup attached, as the FB-54 case reads. */
const decidersComment: PeerComment = {
  id: 'cmt-1',
  body: 'Mockup for the screen is attached below.',
  authorName: 'Decider',
  createdAt: new Date('2026-11-02T09:30:00.000Z'),
  attachments: [mockup],
};

/** An in-memory stand-in for beta (the reads) and the dev item (the writes and the copy ledger). */
function fakeWorld(state: {
  comments: PeerAnswer<PeerComment[]>;
  files: PeerAnswer<PeerAttachment[]>;
  bytes?: PeerAnswer<Buffer>;
  writeNoteFails?: string;
}) {
  const ledger = new Set<string>();
  const notes: { target: CopyTarget; uploaderId: string; text: string }[] = [];
  const files: { target: CopyTarget; name: string; mime: string; bytes: Buffer }[] = [];
  const deps: CopyDeps = {
    listComments: async () => state.comments,
    listFiles: async () => state.files,
    readBytes: async () => state.bytes ?? ok(Buffer.from('PNG!')),
    copiedRows: async () => new Set(ledger),
    recordCopy: async (copy) => {
      ledger.add(`${copy.kind}:${copy.betaRowId}`);
    },
    writeNote: async (target, uploaderId, text) => {
      if (state.writeNoteFails) return { ok: false, code: state.writeNoteFails, detail: 'refused' };
      notes.push({ target, uploaderId, text });
      return { ok: true };
    },
    writeFile: async (target, _uploaderId, file) => {
      files.push({ target, ...file });
      return { ok: true };
    },
  };
  return { deps, ledger, notes, files, state };
}

describe('copyBetaIssue (ISS-1743)', () => {
  it('criterion 1: a beta comment lands on the dev item with its author, time and text', async () => {
    const world = fakeWorld({
      comments: ok([{ ...decidersComment, attachments: [] }]),
      files: ok([]),
    });
    const out = await copyBetaIssue(world.deps, {
      ...BETA,
      target: FEEDBACK,
      uploaderId: UPLOADER,
    });

    expect(out).toEqual({ comments: 1, files: 0, refused: [] });
    expect(world.notes).toHaveLength(1);
    expect(world.notes[0]?.target).toEqual(FEEDBACK);
    expect(world.notes[0]?.uploaderId).toBe(UPLOADER);
    const text = world.notes[0]?.text ?? '';
    expect(text).toContain(
      'Copied from forge-beta ISS-623: comment by Decider at 2026-11-02T09:30:00.000Z.',
    );
    expect(text).toContain('Mockup for the screen is attached below.');
  });

  it('criterion 2: a beta file on the issue and on a comment lands on the dev item, once', async () => {
    const world = fakeWorld({ comments: ok([decidersComment]), files: ok([spec]) });
    const first = await copyBetaIssue(world.deps, {
      ...BETA,
      target: FEEDBACK,
      uploaderId: UPLOADER,
    });

    expect(first).toEqual({ comments: 1, files: 2, refused: [] });
    expect(world.files.map((f) => f.name)).toEqual(['spec.pdf', 'mockup.png']);
    expect(world.notes[0]?.text).toContain('Files on it: mockup.png.');

    // a second run over the same pair: the ledger holds every row, so nothing is written again
    const second = await copyBetaIssue(world.deps, {
      ...BETA,
      target: FEEDBACK,
      uploaderId: UPLOADER,
    });
    expect(second).toEqual({ comments: 0, files: 0, refused: [] });
    expect(world.notes).toHaveLength(1);
    expect(world.files).toHaveLength(2);
  });

  it('criterion 2, a comment added on beta between runs: only the new comment is copied', async () => {
    const world = fakeWorld({ comments: ok([decidersComment]), files: ok([]) });
    await copyBetaIssue(world.deps, { ...BETA, target: FEEDBACK, uploaderId: UPLOADER });

    world.state.comments = ok([
      decidersComment,
      { id: 'cmt-2', body: 'Looks right.', authorName: null, createdAt: null, attachments: [] },
    ]);
    const again = await copyBetaIssue(world.deps, {
      ...BETA,
      target: FEEDBACK,
      uploaderId: UPLOADER,
    });

    expect(again.comments).toBe(1);
    expect(world.notes.map((n) => n.text.split('\n')[0])).toEqual([
      'Copied from forge-beta ISS-623: comment by Decider at 2026-11-02T09:30:00.000Z.',
      'Copied from forge-beta ISS-623: comment by an unnamed author at an unrecorded time.',
    ]);
  });

  it('criterion 3 (negative): a refused beta comment read is reported, recorded nowhere, and copied at the next fire', async () => {
    const world = fakeWorld({
      comments: refused('PEER_FORGE_HTTP_503', 'GET /api/issues/x/comments answered 503'),
      files: ok([]),
    });
    const down = await copyBetaIssue(world.deps, {
      ...BETA,
      target: FEEDBACK,
      uploaderId: UPLOADER,
    });

    expect(down.comments).toBe(0);
    expect(down.refused).toEqual([
      'ISS-623 comments: PEER_FORGE_HTTP_503 (GET /api/issues/x/comments answered 503); tried again next fire',
    ]);
    expect(world.notes).toHaveLength(0);
    expect(world.ledger.size).toBe(0);

    // the next fire reads beta again and it answers: the comment is copied, once
    world.state.comments = ok([decidersComment]);
    const next = await copyBetaIssue(world.deps, {
      ...BETA,
      target: FEEDBACK,
      uploaderId: UPLOADER,
    });
    expect(next).toEqual({ comments: 1, files: 1, refused: [] });
    expect(world.notes).toHaveLength(1);
  });

  it('criterion 3 (negative): a refused file read names the file and is tried at the next fire', async () => {
    const world = fakeWorld({
      comments: ok([]),
      files: ok([spec]),
      bytes: refused('PEER_FORGE_HTTP_404', 'GET /api/attachments/att-spec/download answered 404'),
    });
    const out = await copyBetaIssue(world.deps, {
      ...BETA,
      target: FEEDBACK,
      uploaderId: UPLOADER,
    });

    expect(out.files).toBe(0);
    expect(out.refused).toHaveLength(1);
    expect(out.refused[0]).toContain('file spec.pdf: PEER_FORGE_HTTP_404');
    expect(out.refused[0]).toContain('tried again next fire');
    expect(world.ledger.size).toBe(0);
  });

  it('criterion 3 (negative): a dev-side refusal of a comment is reported and not recorded', async () => {
    const world = fakeWorld({
      comments: ok([decidersComment]),
      files: ok([]),
      writeNoteFails: 'BODY_SCREENED',
    });
    const out = await copyBetaIssue(world.deps, {
      ...BETA,
      target: FEEDBACK,
      uploaderId: UPLOADER,
    });

    expect(out.comments).toBe(0);
    expect(out.refused).toEqual([
      'ISS-623 comment cmt-1: BODY_SCREENED (refused); tried again next fire',
    ]);
    // the comment is not recorded; its file, copied first, is, so the next fire copies only the comment
    expect(world.ledger.has('comment:cmt-1')).toBe(false);
    expect(world.ledger.has('attachment:att-mockup')).toBe(true);
  });

  it('boundary: a comment with no author, time or files reads as provenance with no invented values', () => {
    const text = copiedCommentText('ISS-9', {
      id: 'c',
      body: '  Just text.  ',
      authorName: null,
      createdAt: null,
      attachments: [],
    });
    expect(text).toBe(
      'Copied from forge-beta ISS-9: comment by an unnamed author at an unrecorded time.\n\nJust text.',
    );
  });

  it('boundary: a comment whose only content is a file still copies its note and the file', async () => {
    const world = fakeWorld({
      comments: ok([{ ...decidersComment, body: 'See file.', attachments: [mockup] }]),
      files: ok([]),
    });
    const out = await copyBetaIssue(world.deps, {
      ...BETA,
      target: FEEDBACK,
      uploaderId: UPLOADER,
    });
    expect(out).toEqual({ comments: 1, files: 1, refused: [] });
  });
});
