// The copy half of the beta port (ISS-1743): the comments and files of a forge-beta issue are carried
// onto its dev item, the Feedback item it was ported as or the twin issue it was named on. A comment
// is written as an internal note (on a Feedback item) or a comment (on a twin issue) by the twin's
// owner, its author and time named in its first line, since the write itself carries the fire's time.
// Each beta comment and file is copied once: `beta_port_copies` records it when the copy is made, so
// a fire over a pair copies only what is new. A beta read or a dev write that is refused is named in
// the report and tried again at the next fire; nothing is recorded for it, so nothing is dropped.

import { insertComment } from '../comments/index.js';
import {
  listPeerComments,
  listPeerIssueAttachments,
  type PeerAnswer,
  type PeerAttachment,
  type PeerComment,
  type PeerForge,
  readPeerAttachmentBytes,
} from '../integrations/peer-forge/index.js';
import { persistIssueAttachment } from '../issues/index.js';
import { isRefusal } from '../lib/refusal.js';
import {
  carryDescription,
  type DescriptionDeps,
  realDescriptionDeps,
} from './carry-description.js';
import { attachToFiled, noteOnFeedback } from './ports.js';
import type { BetaPortReport } from './report.js';
import { copiedRowsOf, recordCopy } from './store.js';

/** A file larger than this is never read from beta: refused by name, and tried again at no fire. */
export const MAX_COPY_BYTES = 25 * 1024 * 1024;

/** Where a beta item's comments and files land on the dev side. */
export type CopyTarget =
  | { kind: 'feedback'; projectId: string; itemId: string }
  | { kind: 'issue'; projectId: string; issueId: string };

/** The dev write's answer: done, or refused with the code and the detail the report names. */
export type CopyWrite = { ok: true } | { ok: false; code: string; detail: string };

/** What the copy reads from beta and writes on dev. The fire binds the real ones (`realCopyDeps`). */
export interface CopyDeps {
  listComments: (betaIssueId: string) => Promise<PeerAnswer<PeerComment[]>>;
  listFiles: (betaIssueId: string) => Promise<PeerAnswer<PeerAttachment[]>>;
  readBytes: (file: PeerAttachment) => Promise<PeerAnswer<Buffer>>;
  copiedRows: (betaIssueId: string) => Promise<Set<string>>;
  recordCopy: (copy: {
    betaIssueId: string;
    betaRowId: string;
    kind: 'comment' | 'attachment';
    devProjectId: string;
  }) => Promise<void>;
  writeNote: (target: CopyTarget, uploaderId: string, text: string) => Promise<CopyWrite>;
  writeFile: (
    target: CopyTarget,
    uploaderId: string,
    file: { name: string; mime: string; bytes: Buffer },
  ) => Promise<CopyWrite>;
}

export interface CopyResult {
  comments: number;
  files: number;
  /** Each refusal, named with its beta issue and why; each is tried again at the next fire. */
  refused: string[];
}

const tryAgain = 'tried again next fire';

/** The note a comment is written as: who wrote it on beta, when, what it said, and the files it held. */
export function copiedCommentText(betaKey: string, comment: PeerComment): string {
  const who = comment.authorName ?? 'an unnamed author';
  const when = comment.createdAt ? comment.createdAt.toISOString() : 'an unrecorded time';
  const files = comment.attachments.map((a) => a.name);
  return [
    `Copied from forge-beta ${betaKey}: comment by ${who} at ${when}.`,
    '',
    comment.body.trim(),
    ...(files.length > 0 ? ['', `Files on it: ${files.join(', ')}.`] : []),
  ].join('\n');
}

const byTime = (a: PeerComment, b: PeerComment) =>
  (a.createdAt?.getTime() ?? Number.MAX_SAFE_INTEGER) -
  (b.createdAt?.getTime() ?? Number.MAX_SAFE_INTEGER);

/**
 * Copies what is new on one beta issue onto its dev target: its files first (the issue's own, then
 * each comment's), then its comments oldest first. Each copy is recorded as it is made, so a refusal
 * midway leaves the rest for the next fire and nothing is copied twice.
 */
export async function copyBetaIssue(
  deps: CopyDeps,
  input: { betaIssueId: string; betaKey: string; target: CopyTarget; uploaderId: string },
): Promise<CopyResult> {
  const { betaIssueId, betaKey, target, uploaderId } = input;
  const result: CopyResult = { comments: 0, files: 0, refused: [] };
  const copied = await deps.copiedRows(betaIssueId);

  const comments = await deps.listComments(betaIssueId);
  if (!comments.ok) {
    result.refused.push(
      `${betaKey} comments: ${comments.refusal.code} (${comments.refusal.detail}); ${tryAgain}`,
    );
  }
  const files = await deps.listFiles(betaIssueId);
  if (!files.ok) {
    result.refused.push(
      `${betaKey} files: ${files.refusal.code} (${files.refusal.detail}); ${tryAgain}`,
    );
  }
  const rows = comments.ok ? [...comments.value].sort(byTime) : [];

  const owed = [...(files.ok ? files.value : []), ...rows.flatMap((c) => c.attachments)].filter(
    (f) => !copied.has(`attachment:${f.id}`),
  );
  for (const file of owed) {
    const bytes = await deps.readBytes(file);
    if (!bytes.ok) {
      result.refused.push(
        `${betaKey} file ${file.name}: ${bytes.refusal.code} (${bytes.refusal.detail}); ${tryAgain}`,
      );
      continue;
    }
    const wrote = await deps.writeFile(target, uploaderId, {
      name: file.name,
      mime: file.mime,
      bytes: bytes.value,
    });
    if (!wrote.ok) {
      result.refused.push(
        `${betaKey} file ${file.name}: ${wrote.code} (${wrote.detail}); ${tryAgain}`,
      );
      continue;
    }
    await deps.recordCopy({
      betaIssueId,
      betaRowId: file.id,
      kind: 'attachment',
      devProjectId: target.projectId,
    });
    result.files += 1;
  }

  for (const comment of rows.filter((c) => !copied.has(`comment:${c.id}`))) {
    const wrote = await deps.writeNote(target, uploaderId, copiedCommentText(betaKey, comment));
    if (!wrote.ok) {
      result.refused.push(
        `${betaKey} comment ${comment.id}: ${wrote.code} (${wrote.detail}); ${tryAgain}`,
      );
      continue;
    }
    await deps.recordCopy({
      betaIssueId,
      betaRowId: comment.id,
      kind: 'comment',
      devProjectId: target.projectId,
    });
    result.comments += 1;
  }
  return result;
}

/** The fire's report line for one beta issue whose copy wrote something. */
export function copiedLine(twinSlug: string, betaKey: string, result: CopyResult): string {
  return `${twinSlug}: beta ${betaKey}: ${result.comments} comment(s) and ${result.files} file(s) copied to its dev item`;
}

/** Copies what is new on each paired beta issue onto its dev item, naming each refusal in the report. */
export async function carryCopies(args: {
  peer: PeerForge;
  report: BetaPortReport;
  twin: { id: string; slug: string; createdBy: string };
  betaIssues: readonly { id: string; key: string; description?: string | null | undefined }[];
  pairs: ReadonlyMap<string, { devIssueId: string | null; devFeedbackId: string | null }>;
  deps?: CopyDeps;
  descriptionDeps?: DescriptionDeps;
}): Promise<void> {
  const deps = args.deps ?? realCopyDeps(args.peer);
  const described = args.descriptionDeps ?? realDescriptionDeps(args.peer, deps.writeNote);
  for (const beta of args.betaIssues) {
    const pair = args.pairs.get(beta.id);
    if (!pair) continue;
    const target: CopyTarget | null = pair.devFeedbackId
      ? { kind: 'feedback', projectId: args.twin.id, itemId: pair.devFeedbackId }
      : pair.devIssueId
        ? { kind: 'issue', projectId: args.twin.id, issueId: pair.devIssueId }
        : null;
    if (!target) continue;
    try {
      const result = await copyBetaIssue(deps, {
        betaIssueId: beta.id,
        betaKey: beta.key,
        target,
        uploaderId: args.twin.createdBy,
      });
      if (result.comments + result.files > 0) {
        args.report.carried.push(copiedLine(args.twin.slug, beta.key, result));
      }
      args.report.refused.push(...result.refused.map((r) => `${args.twin.slug}: ${r}`));
      const edit = await carryDescription(described, {
        betaIssueId: beta.id,
        betaKey: beta.key,
        listed: beta.description,
        target,
        uploaderId: args.twin.createdBy,
      });
      if (edit.carried) {
        args.report.carried.push(
          `${args.twin.slug}: beta ${beta.key}: its edited description copied to its dev item`,
        );
      }
      args.report.refused.push(...edit.refused.map((r) => `${args.twin.slug}: ${r}`));
    } catch (err) {
      const said = err instanceof Error ? err.message : String(err);
      args.report.refused.push(
        `${args.twin.slug}: beta ${beta.key} copy: BETA_PORT_COPY_FAILED (${said}); ${tryAgain}`,
      );
    }
  }
}

function failureOf(err: unknown): { code: string; detail: string } {
  if (isRefusal(err)) {
    return {
      code: err.refusals[0]?.code ?? err.fallbackCode,
      detail: err.refusals[0]?.detail ?? err.message,
    };
  }
  return {
    code: 'BETA_PORT_COPY_FAILED',
    detail: err instanceof Error ? err.message : String(err),
  };
}

/** The deps a fire binds: beta through the peer client, dev through the comment, issue and feedback writes. */
export function realCopyDeps(peer: PeerForge): CopyDeps {
  return {
    listComments: (id) => listPeerComments(peer, id),
    listFiles: (id) => listPeerIssueAttachments(peer, id),
    readBytes: (file) => readPeerAttachmentBytes(peer, file, MAX_COPY_BYTES),
    copiedRows: copiedRowsOf,
    recordCopy,
    writeNote: async (target, uploaderId, text) => {
      try {
        if (target.kind === 'feedback') {
          const out = await noteOnFeedback({
            projectId: target.projectId,
            ref: target.itemId,
            actor: { userId: uploaderId, agency: 'agent' },
            text,
          });
          if (out.ok) return { ok: true };
          const first = out.refusals[0];
          return {
            ok: false,
            code: first?.code ?? 'BETA_PORT_COPY_FAILED',
            detail: first?.detail ?? 'refused',
          };
        }
        await insertComment({
          issueId: target.issueId,
          authorId: uploaderId,
          authorDeviceId: null,
          body: text,
          parentId: null,
          declaresRecordRoute: false,
          intent: 'note',
        });
        return { ok: true };
      } catch (err) {
        return { ok: false, ...failureOf(err) };
      }
    },
    writeFile: async (target, uploaderId, file) => {
      try {
        if (target.kind === 'feedback') {
          const out = await attachToFiled({
            projectId: target.projectId,
            itemId: target.itemId,
            uploadedBy: uploaderId,
            files: [
              { name: file.name, mime: file.mime, contentBase64: file.bytes.toString('base64') },
            ],
          });
          const refused = out.refused[0];
          if (refused)
            return { ok: false, code: refused.refusal.code, detail: refused.refusal.detail };
          return out.attached.length === 1
            ? { ok: true }
            : { ok: false, code: 'BETA_PORT_COPY_FAILED', detail: 'no file was attached' };
        }
        await persistIssueAttachment({
          issueId: target.issueId,
          name: file.name,
          mime: file.mime,
          bytes: file.bytes,
          uploaderId,
          uploaderAgency: 'agent',
        });
        return { ok: true };
      } catch (err) {
        return { ok: false, ...failureOf(err) };
      }
    },
  };
}
