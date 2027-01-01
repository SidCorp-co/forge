/**
 * The files a verdict at the requirement cites (ISS-2396 c7, FB-1711): a judge with no issue behind
 * its verdict keeps its screenshots and clips on a comment of the requirement
 * (`POST /api/comments/:commentId/attachments`) and cites one by its name, its id or its download
 * address. What the requirement keeps is read here; the verdict door refuses a citation of a file it
 * does not keep, or of a path on the machine that took it, and every read answers the files cited.
 */

import { citedAttachmentId } from '@forge/contracts/release-page';
import { type RequirementVerdictFile, requirementKey } from '@forge/contracts/requirements';
import { asc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { commentAttachments, comments } from '../db/schema.js';
import { citationForm } from '../messaging/evidence-citation.js';
import type { RequirementRefusal } from './rules.js';

/** Every file kept on a comment of the requirements `ids`, oldest first, by requirement. */
export async function keptFilesOf(
  ids: readonly string[],
): Promise<Map<string, RequirementVerdictFile[]>> {
  const out = new Map<string, RequirementVerdictFile[]>();
  if (ids.length === 0) return out;
  const rows = await db
    .select({
      requirementId: comments.requirementId,
      attachmentId: commentAttachments.id,
      name: commentAttachments.name,
      mime: commentAttachments.mime,
    })
    .from(commentAttachments)
    .innerJoin(comments, eq(comments.id, commentAttachments.commentId))
    .where(inArray(comments.requirementId, [...new Set(ids)]))
    .orderBy(asc(commentAttachments.createdAt));
  for (const r of rows) {
    if (!r.requirementId) continue;
    const file = {
      attachmentId: r.attachmentId,
      name: r.name,
      mime: r.mime,
      url: `/api/comments/attachments/${r.attachmentId}`,
    };
    out.set(r.requirementId, [...(out.get(r.requirementId) ?? []), file]);
  }
  return out;
}

/** The kept file one citation names, by id or download address first, else by name; null where it names none kept. */
function fileNamed(
  cited: string,
  kept: readonly RequirementVerdictFile[],
): RequirementVerdictFile | null {
  const id = citedAttachmentId(cited);
  if (id) return kept.find((f) => f.attachmentId.toLowerCase() === id) ?? null;
  const name = cited.trim();
  return kept.find((f) => f.name === name) ?? null;
}

// a file is cited by its id, its download address, or a bare name with an extension (`signup.png`);
// a sentence saying what was run and seen names no file and is taken as written
const FILE_NAME = /^[^\s/\\]+\.[a-z0-9]{1,8}$/iu;
const namesAFile = (cited: string) =>
  citedAttachmentId(cited) !== null || FILE_NAME.test(cited.trim());

/** The kept files `evidence` cites, each once, in the order cited. */
export function filesCited(
  evidence: readonly string[],
  kept: readonly RequirementVerdictFile[],
): RequirementVerdictFile[] {
  const out: RequirementVerdictFile[] = [];
  for (const cited of evidence) {
    const file = fileNamed(cited, kept);
    if (file && !out.some((f) => f.attachmentId === file.attachmentId)) out.push(file);
  }
  return out;
}

/**
 * Each citation that names a file the requirement does not keep, or a path on the machine that took
 * it. A web link and a repository path name no file and are taken as they are; a link to a file of
 * this tracker (its id or download address) is a file citation and is held to what is kept.
 */
export function unheldEvidenceRefusals(input: {
  reqSeq: number;
  code: string;
  evidence: readonly string[];
  kept: readonly RequirementVerdictFile[];
}): RequirementRefusal[] {
  const key = requirementKey(input.reqSeq);
  const upload = `upload it to a comment on ${key} (POST /api/projects/:id/requirements/${key}/comments with intent note, then POST /api/comments/:commentId/attachments, field file) and cite it by its name, its id or its url`;
  const out: RequirementRefusal[] = [];
  input.evidence.forEach((cited, i) => {
    // a file's id or download address reads as `attachment` before any other form
    const form = citationForm(cited);
    if (form === 'machine-path') {
      out.push({
        code: 'REQUIREMENT_VERDICT_EVIDENCE_UNHELD',
        path: `/evidence/${i}`,
        detail: `${key} ${input.code} cites \`${cited}\`, a path on the machine that took it, which nobody else can open: ${upload}.`,
      });
      return;
    }
    if (form !== 'attachment' || !namesAFile(cited)) return;
    if (fileNamed(cited, input.kept)) return;
    const held = input.kept.map((f) => f.name);
    out.push({
      code: 'REQUIREMENT_VERDICT_EVIDENCE_UNHELD',
      path: `/evidence/${i}`,
      detail: `${key} ${input.code} cites \`${cited}\`, which names no file ${key} keeps (${held.length > 0 ? `it keeps ${held.join(', ')}` : 'it keeps none'}): ${upload}. A web link or a repository path is cited as it is, a file at the repository's root as \`./<name>\`.`,
    });
  });
  return out;
}
