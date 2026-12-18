// The files of a feedback item travel to the issues its triage routed it to (ISS-1885, REQ-128): a
// member's mockup that sits on FB-62 must be readable by the builder of the issue built from it, with
// nobody stepping in. SidCRM, 2026-12-17: the feedback held none and the builder stopped at "mockup 37
// not found". Core copies each attachment onto the issue's own attachments, so the issue read path and
// the runner's issue reads show them with no second lookup. Idempotent: a file the issue already holds
// (same name and size) is skipped, so the copy can run after each triage and each later attach.
// The files go as posted: core no longer masks what a member sends (owner ruling 2026-12-17).

import { asc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { feedbackAttachments, feedbackRouteIssues } from '../db/schema-feedback.js';
import { issueAttachments } from '../db/schema-issues.js';
import { getStorage } from '../integrations/index.js';
import { persistIssueAttachment } from '../issues/index.js';
import { logger } from '../lib/logger.js';

export interface CarriedFiles {
  /** Files written onto an issue: `ISS-id` is the issue's row id, never shown. */
  copied: { issueId: string; name: string }[];
  /** Files an issue already held. */
  already: number;
  /** Files that could not go, with why; the feedback keeps them either way. */
  notCarried: { issueId: string; name: string; why: string }[];
}

/**
 * Copy every attachment of the feedback `feedbackId` onto each issue its route names (or onto
 * `onlyIssueId` where one is given). Never throws for a file: one that cannot go is listed.
 */
export async function carryFeedbackFilesToIssues(input: {
  projectId: string;
  feedbackId: string;
  uploadedBy: string;
  onlyIssueId?: string;
}): Promise<CarriedFiles> {
  const out: CarriedFiles = { copied: [], already: 0, notCarried: [] };
  const files = await db
    .select()
    .from(feedbackAttachments)
    .where(eq(feedbackAttachments.feedbackId, input.feedbackId))
    .orderBy(asc(feedbackAttachments.createdAt));
  if (files.length === 0) return out;
  const routed = await db
    .select({ issueId: feedbackRouteIssues.issueId })
    .from(feedbackRouteIssues)
    .where(eq(feedbackRouteIssues.feedbackId, input.feedbackId));
  const issueIds = routed
    .map((r) => r.issueId)
    .filter((id) => !input.onlyIssueId || id === input.onlyIssueId);
  if (issueIds.length === 0) return out;
  const held = await db
    .select({
      issueId: issueAttachments.issueId,
      name: issueAttachments.name,
      size: issueAttachments.size,
    })
    .from(issueAttachments)
    .where(inArray(issueAttachments.issueId, issueIds));
  for (const file of files) {
    for (const issueId of issueIds) {
      if (held.some((h) => h.issueId === issueId && h.name === file.name && h.size === file.size)) {
        out.already += 1;
        continue;
      }
      try {
        const bytes = await getStorage().get(file.storagePath);
        await persistIssueAttachment({
          issueId,
          name: file.name,
          mime: file.mime,
          bytes,
          uploaderId: input.uploadedBy,
          uploaderAgency: 'agent',
        });
        out.copied.push({ issueId, name: file.name });
      } catch (err) {
        logger.error(
          { err, issueId, attachmentId: file.id },
          'feedback: carrying a file to its issue failed',
        );
        out.notCarried.push({
          issueId,
          name: file.name,
          why: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
  return out;
}

/**
 * After a triage commits: where it routed the item to issues, its files travel to them. Never a
 * reason for the triage to fail; a file that did not go is logged and the next carry lists it.
 */
export async function carryAfterTriage(
  projectId: string,
  uploadedBy: string,
  out: { ok: boolean; feedback?: { id: string }; effect?: { route: string } },
): Promise<void> {
  if (!out.ok || out.effect?.route !== 'issue' || !out.feedback) return;
  await carryFeedbackFilesToIssues({ projectId, feedbackId: out.feedback.id, uploadedBy }).catch(
    (err: unknown) =>
      logger.error(
        { err, feedback: out.feedback?.id },
        'feedback: carrying files to the issue threw',
      ),
  );
}
