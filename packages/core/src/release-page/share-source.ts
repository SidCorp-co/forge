// How a release page is shared (REQ-40 BC-11): the `release` subject source of the Share port. The
// subject is the version; the frozen document is the page's user view as the person sharing it reads
// it now, with nothing a link's reader may act on. Each clip or picture is handed out only when the
// share is opened, as a short-lived download ticket minted for that opening and that file alone, so
// a frozen page never holds a link that outlives it. The port's type is the shares module's; this
// module meets it by shape, since `shares` sits after `release` and is never imported from here.

import type { ActorAgency } from '@forge/contracts/permissions';
import {
  type ReleaseHighlights,
  type ReleasePageChange,
  type ReleasePageSnapshot,
  ReleasePageSnapshotSchema,
} from '@forge/contracts/release-page';
import {
  SHARE_SUBJECT_KINDS,
  type ShareFrozen,
  type ShareRefusalCode,
} from '@forge/contracts/shares';
import type { ProjectAccess } from '../lib/authz.js';
import { isRefusal, refuser } from '../lib/refusal.js';
import { holds } from '../permissions/index.js';
import { createDownloadTicket } from '../uploads/index.js';
import { nameInBackground } from './naming-refresh.js';
import { readReleasePage, userKnownIssues } from './read.js';
import { refreshInBackground } from './refresh.js';
import { relinkedVisual } from './visuals.js';

const refuseShare = refuser<ShareRefusalCode>('SHARE_REFUSED');

/** The highlights with every media link taken out, or each replaced by `link(attachmentId)`. */
async function relinked(
  highlights: ReleaseHighlights,
  link: (attachmentId: string) => Promise<string> | null,
): Promise<ReleaseHighlights> {
  if (highlights.state !== 'drafted') return highlights;
  const out = [];
  for (const h of highlights.highlights) {
    // a highlight a release ended with before REQ-70 BC-2 may show nothing, and says why
    if (!h.media) {
      out.push(h);
      continue;
    }
    const { url: _url, poster: kept, ...media } = h.media;
    const url = await link(media.attachmentId);
    let poster = kept;
    if (kept) {
      const { url: _still, ...still } = kept;
      const stillUrl = await link(still.attachmentId);
      poster = stillUrl ? { ...still, url: stillUrl } : still;
    }
    const linked = url ? { ...media, url } : media;
    out.push({ ...h, media: poster === undefined ? linked : { ...linked, poster } });
  }
  return { ...highlights, highlights: out };
}

type Line = Pick<ReleasePageChange, 'visual'>;

/** Each line's visual with every link taken out, or each replaced by `link(attachmentId)`. */
async function relinkedLines<C extends Line>(
  lines: { improvements: readonly C[]; fixes: readonly C[] },
  link: (attachmentId: string) => Promise<string> | null,
): Promise<{ improvements: C[]; fixes: C[] }> {
  const on = async (c: C): Promise<C> => ({ ...c, visual: await relinkedVisual(c.visual, link) });
  return {
    improvements: await Promise.all(lines.improvements.map(on)),
    fixes: await Promise.all(lines.fixes.map(on)),
  };
}

/** A download ticket for one attachment, minted now for `readerId` alone. */
const ticketFor =
  (projectId: string, readerId: string | null) =>
  async (attachmentId: string): Promise<string> => {
    const ticket = await createDownloadTicket({
      targetType: 'issue',
      attachmentId,
      projectId,
      issuedToUserId: readerId,
      issuedToDeviceId: null,
    });
    return `/api/uploads/download/${ticket.id}`;
  };

/**
 * The highlights with each clip or picture behind a short-lived download ticket minted now for
 * `readerId` and that file alone: a reader who holds no right to the project's attachments, a share's
 * opener or an instance's member reading What's new, plays it from the ticket.
 */
export async function ticketedHighlights(
  highlights: ReleaseHighlights,
  projectId: string,
  readerId: string | null,
): Promise<ReleaseHighlights> {
  return relinked(highlights, ticketFor(projectId, readerId));
}

async function freeze(input: {
  projectId: string;
  subjectId: string;
  userId: string;
  agency: ActorAgency;
  access: ProjectAccess;
}): Promise<ReleasePageSnapshot> {
  let page: Awaited<ReturnType<typeof readReleasePage>>;
  try {
    page = await readReleasePage({
      projectId: input.projectId,
      version: input.subjectId,
      view: 'user',
      viewer: {
        userId: input.userId,
        agency: input.agency,
        isAdmin: holds(input.access, 'project.admin'),
        mayApprove: holds(input.access, 'releases.approve'),
        mayShare: false,
      },
      onOwed: refreshInBackground,
      onNamingOwed: nameInBackground,
    });
  } catch (err) {
    if (isRefusal(err, 'RELEASE_PAGE_NOT_FOUND') || isRefusal(err, 'RELEASE_VERSION_SHAPE')) {
      throw refuseShare(
        'SHARE_SUBJECT_NOT_FOUND',
        `"${input.subjectId}" is not a release of this project; a release subject is the version of one release, as its page names it`,
        '/subjectId',
      );
    }
    throw err;
  }
  // a share names no person: who names the release, and who may approve it, are the live page's alone
  const {
    namer: _namer,
    approvers: _approvers,
    pendingApproval: _pendingApproval,
    ...header
  } = page.header;
  // what stalled delivery is the team's record, not the reader's: a share carries no stall
  const { stalls: _stalls, ...shown } = page;
  const frozen = {
    ...shown,
    header,
    view: 'user' as const,
    technical: null,
    highlights: await relinked(page.highlights, () => null),
    ...(await relinkedLines(page, () => null)),
    // the user view counts no owed visual, and no master posts from a share
    visualsOwed: null,
    card: null,
    can: { share: false, export: true, approve: false },
  };
  return ReleasePageSnapshotSchema.parse(frozen);
}

/** The frozen page as one opening hands it out: each clip or picture behind a ticket minted now, for this opener. */
async function opened(
  frozen: ShareFrozen,
  ctx: { projectId: string; openerId: string | null },
): Promise<ShareFrozen> {
  const page = ReleasePageSnapshotSchema.parse(frozen);
  return {
    ...page,
    highlights: await ticketedHighlights(page.highlights, ctx.projectId, ctx.openerId),
    ...(await relinkedLines(page, ticketFor(ctx.projectId, ctx.openerId))),
    // a share frozen before the user view stopped carrying QA's reasons still opens without them
    knownIssues: userKnownIssues(page.knownIssues, 'user'),
  };
}

export const releaseShareSource = {
  kind: SHARE_SUBJECT_KINDS[3],
  freeze,
  opened,
};
