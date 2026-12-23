
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { type ChangeRequestHost, repoPullRequests } from '../../db/schema-repo-projection.js';
import { forgeReads } from '../index.js';
import { applyPullRequestEvent, type PullRequestPayload } from './projection.js';
import { linkedIssuesOfNumber, type NamedLink } from './repo-projection.js';
import type { OpenedChangeRequest, SourceHost } from './types.js';

type OpenedProjectionOutcome =
  | 'recorded'
  | 'superseded'
  | 'not-recorded';

interface OpenedProjectionResult {
  outcome: OpenedProjectionOutcome;
  issueIds: string[];
  linkedIssues: NamedLink[];
  linked: string[];
  unread: string[];
  issueId: string | null;
  noIssue: string | null;
  reason: string | null;
}

// The identity columns are NOT NULL and the merge route resolves on them: a partial row is refused by name, never widened to.
export class OpenedPullRequestIncomplete extends Error {
  readonly missing: string[];
  constructor(
    missing: string[],
    repository: string,
    opts: { provider?: string; number?: number; readBack?: string } = {},
  ) {
    const which = opts.number ? ` #${opts.number}` : '';
    const refresh = opts.number
      ? `\`POST /api/projects/:id/integrations/source/change-requests/${opts.number}/refresh\` re-reads it and writes the row, and so does a webhook delivery for it.`
      : 'A webhook delivery for it writes the row.';
    super(
      `${opts.provider ?? 'the source host'}: the answer to opening change request${which} on ${repository} carried no ` +
        `${missing.join(', no ')}${opts.readBack ? `, and reading it back did not supply it (${opts.readBack})` : ''}, ` +
        `so Forge cannot write the projection row the merge route resolves on. The change request EXISTS on the host. ${refresh}`,
    );
    this.name = 'OpenedPullRequestIncomplete';
    this.missing = missing;
  }
}

// `updated_at` is required because its absence is louder than its presence: a null payload_updated_at always wins in `setWhere` and would overwrite a merged row.
interface RowIdentity {
  number: number;
  headRef: string;
  headSha: string;
  baseRef: string;
  baseSha: string;
  updatedAt: string;
}

function missingOf(opened: OpenedChangeRequest): string[] {
  const missing: string[] = [];
  if (!opened.number) missing.push('number');
  if (!opened.headRef) missing.push('head ref');
  if (!opened.headSha) missing.push('head sha');
  if (!opened.baseRef) missing.push('base ref');
  if (!opened.baseSha) missing.push('base sha');
  if (!opened.updatedAt) missing.push('updated at');
  return missing;
}

function identityOf(opened: OpenedChangeRequest): RowIdentity | { missing: string[] } {
  const missing = missingOf(opened);
  if (missing.length > 0) return { missing };
  return {
    number: opened.number,
    headRef: opened.headRef,
    headSha: opened.headSha as string,
    baseRef: opened.baseRef,
    baseSha: opened.baseSha as string,
    updatedAt: opened.updatedAt as string,
  };
}

function payloadFor(args: {
  repository: string;
  opened: OpenedChangeRequest;
  identity: RowIdentity;
  description: string | null;
}): PullRequestPayload {
  const { opened, identity } = args;
  return {
    action: 'opened',
    pull_request: {
      number: identity.number,
      title: opened.title,
      body: args.description,
      ...(opened.url === null ? {} : { html_url: opened.url }),
      state: opened.state,
      draft: opened.draft,
      merged: false,
      merged_at: null,
      merge_commit_sha: null,
      updated_at: identity.updatedAt,
      head: { ref: identity.headRef, sha: identity.headSha },
      base: { ref: identity.baseRef, sha: identity.baseSha },
    },
    repository: { full_name: args.repository },
  };
}

export async function projectOpenedPullRequest(args: {
  projectId: string;
  bindingId: string;
  host?: ChangeRequestHost;
  repository: string;
  opened: OpenedChangeRequest;
  description?: string | null;
}): Promise<OpenedProjectionResult> {
  const identity = identityOf(args.opened);
  if ('missing' in identity) {
    throw new OpenedPullRequestIncomplete(identity.missing, args.repository, {
      ...(args.host ? { provider: args.host } : {}),
      ...(args.opened.number ? { number: args.opened.number } : {}),
    });
  }

  const written = await applyPullRequestEvent(
    {
      projectId: args.projectId,
      bindingId: args.bindingId,
      ...(args.host ? { host: args.host } : {}),
    },
    payloadFor({
      repository: args.repository,
      opened: args.opened,
      identity,
      description: args.description ?? null,
    }),
    'creation',
  );

  // The write has committed: a failed readback is caught, never thrown, or a committed row would read `not-recorded`.
  let row: { issueIds: string[]; links: NamedLink[] } | undefined;
  let unread: string | null = null;
  try {
    row = await linkedIssuesOfNumber(args.bindingId, identity.number);
  } catch (err) {
    unread =
      `the row for #${identity.number} on ${args.repository} could not be read back (${String(err)}), ` +
      'so the issue it links to is not reported here.';
  }
  const issueIds = row?.issueIds ?? [];
  const linkedIssues = row?.links ?? [];
  const issueId = issueIds[0] ?? null;
  const keyOf = await forgeReads().issueKeys(args.projectId, issueIds);
  const linked = issueIds.map((id) => keyOf.get(id) ?? id);
  const unreadRanges = forgeReads().unreadTitleRanges(args.opened.title ?? null);
  const noIssue =
    row && issueIds.length === 0
      ? await forgeReads().noIssueForChangeRequest({
          projectId: args.projectId,
          headRef: identity.headRef,
          title: args.opened.title ?? null,
          description: args.description ?? null,
        })
      : null;

  if (written > 0) {
    return {
      outcome: 'recorded',
      issueIds,
      linkedIssues,
      linked,
      unread: unreadRanges,
      issueId,
      noIssue,
      reason: unread === null ? null : `${unread} The row itself was written.`,
    };
  }
  // Zero writes here is `superseded` only (the ON CONFLICT decline); a failed readback leaves linkage unknown, never the outcome.
  if (unread !== null) {
    return {
      outcome: 'superseded',
      issueIds: [],
      linkedIssues: [],
      linked: [],
      unread: unreadRanges,
      issueId: null,
      noIssue: null,
      reason:
        `Forge already holds a record of #${identity.number} on ${args.repository}, which is at least as ` +
        `new as this creation answer, so the stored one stands and nothing was overwritten. ${unread}`,
    };
  }
  if (row) {
    return {
      outcome: 'superseded',
      issueIds,
      linkedIssues,
      linked,
      unread: unreadRanges,
      issueId,
      noIssue,
      reason:
        `Forge already holds a record of #${args.opened.number} on ${args.repository}, which is at least ` +
        'as new as this creation answer, so the stored one stands. Nothing was overwritten.',
    };
  }
  return {
    outcome: 'not-recorded',
    issueIds: [],
    linkedIssues: [],
    linked: [],
    unread: unreadRanges,
    issueId: null,
    noIssue: null,
    reason:
      `the projection writer wrote no row for #${args.opened.number} on ${args.repository} and no row for ` +
      'that number is there, which is a state this path does not otherwise produce. The change request EXISTS ' +
      'on its host; merging it through Forge needs a row, and none is here.',
  };
}

// GitLab answers a create before computing the diff, so a missing head or base sha is read back from the host once.
export async function recordOpenedChangeRequest(args: {
  projectId: string;
  host: SourceHost;
  opened: OpenedChangeRequest;
  description?: string | null;
}): Promise<{ opened: OpenedChangeRequest; projection: OpenedProjectionResult }> {
  const { host } = args;
  const project = (opened: OpenedChangeRequest) =>
    projectOpenedPullRequest({
      projectId: args.projectId,
      bindingId: host.bindingId,
      host: host.provider,
      repository: host.fullName,
      opened,
      description: args.description ?? null,
    });
  const missing = missingOf(args.opened);
  if (missing.length === 0 || !args.opened.number) {
    return { opened: args.opened, projection: await project(args.opened) };
  }
  let read: OpenedChangeRequest;
  try {
    read = await host.readChangeRequest(args.opened.number);
  } catch (err) {
    throw new OpenedPullRequestIncomplete(missing, host.fullName, {
      provider: host.provider,
      number: args.opened.number,
      readBack: `the read failed: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
  const whole: OpenedChangeRequest = {
    ...args.opened,
    headRef: args.opened.headRef || read.headRef,
    headSha: args.opened.headSha ?? read.headSha,
    baseRef: args.opened.baseRef || read.baseRef,
    baseSha: args.opened.baseSha ?? read.baseSha,
    updatedAt: args.opened.updatedAt ?? read.updatedAt,
  };
  if (missingOf(whole).length > 0) {
    throw new OpenedPullRequestIncomplete(missingOf(whole), host.fullName, {
      provider: host.provider,
      number: args.opened.number,
      readBack: `${host.provider} answered the read without it too`,
    });
  }
  return { opened: whole, projection: await project(whole) };
}

export async function changeRequestOpen(
  bindingId: string,
  number: number,
): Promise<boolean | null> {
  const [row] = await db
    .select({ state: repoPullRequests.state })
    .from(repoPullRequests)
    .where(and(eq(repoPullRequests.bindingId, bindingId), eq(repoPullRequests.number, number)))
    .limit(1);
  return row ? row.state === 'open' : null;
}
