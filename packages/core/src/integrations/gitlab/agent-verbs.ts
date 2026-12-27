import type { SourceHost } from '../source-host/index.js';
import {
  refuseSourceHostInput,
  SourceHostCallError,
  SourceHostOutcomeUnknown,
  SourceHostUnavailable,
} from '../source-host/index.js';
import type { GitLabClient } from './client.js';
import type { MergeRequestBody } from './merge.js';

const DIFF_CAP_BYTES = 256 * 1024;
const DIFF_MAX_PAGES = 10;

interface UserBody {
  id?: number;
  username?: string;
}

const enc = encodeURIComponent;

function mergeRequestUrl(client: GitLabClient, iid: number): string | null {
  return client.webUrl ? `${client.webUrl}/-/merge_requests/${iid}` : null;
}

type AgentVerbs = Pick<
  SourceHost,
  'diff' | 'comment' | 'openChangeRequest' | 'requestReview' | 'submitReview'
>;

/** The judgement verbs on a GitLab merge request: notes, reviewers, approvals, a diff. */
export function gitlabAgentVerbs(
  client: GitLabClient,
  branchHead: (branch: string) => Promise<string>,
): AgentVerbs {
  const mrPath = (iid: number, suffix = '') => client.project(`/merge_requests/${iid}${suffix}`);
  let me: Promise<UserBody> | null = null;
  const whoAmI = () => {
    me ??= client.json<UserBody>('GET', '/user');
    return me;
  };
  // A note GitLab answers without an id cannot be addressed or deduped, so it is a host failure.
  const note = async (iid: number, body: string) => {
    const written = await client.json<{ id?: number; created_at?: string | null }>(
      'POST',
      mrPath(iid, '/notes'),
      { body },
    );
    if (!written.id) {
      throw new SourceHostCallError(502, `GitLab wrote a note on !${iid} and answered no note id`);
    }
    return { id: written.id, created_at: written.created_at ?? null };
  };

  // only a create never sent or explicitly refused (a 4xx, a held 429) wrote nothing
  const create = async (args: Parameters<SourceHost['openChangeRequest']>[0]) => {
    try {
      return await client.json<MergeRequestBody>('POST', client.project('/merge_requests'), {
        source_branch: args.head,
        target_branch: args.base,
        title: args.draft ? `Draft: ${args.title}` : args.title,
        ...(args.body === undefined ? {} : { description: args.body }),
      });
    } catch (err) {
      if (err instanceof SourceHostUnavailable) throw err;
      if (err instanceof SourceHostCallError && err.status < 500) throw err;
      throw new SourceHostOutcomeUnknown(
        `GitLab gave no usable answer to creating a merge request for ${args.head} into ${args.base} on ${client.fullName} (${client.scrub(err instanceof Error ? err.message : String(err))}), so whether it exists is unknown. Do NOT open it again before reading the project's merge requests on GitLab; where one for ${args.head} is there, \`POST /api/projects/:id/integrations/source/change-requests/<number>/refresh\` (project.write) records it.`,
      );
    }
  };

  return {
    async diff({ number, maxBytes }) {
      const files = await client.pages<{ old_path?: string; new_path?: string; diff?: string }>(
        mrPath(number, '/diffs'),
        DIFF_MAX_PAGES,
      );
      const whole = client.scrub(
        files
          .map(
            (f) =>
              `diff --git a/${f.old_path} b/${f.new_path}\n--- a/${f.old_path}\n+++ b/${f.new_path}\n${f.diff ?? ''}`,
          )
          .join(''),
      );
      const cap = maxBytes ?? DIFF_CAP_BYTES;
      const buf = Buffer.from(whole, 'utf8');
      const truncated = buf.byteLength > cap;
      return {
        number,
        repository: client.fullName,
        bytes: buf.byteLength,
        truncated,
        diff: truncated ? buf.subarray(0, cap).toString('utf8') : whole,
      };
    },

    async comment({ number, body }) {
      const written = await note(number, body);
      const url = mergeRequestUrl(client, number);
      return {
        commentId: written.id,
        url: url ? `${url}#note_${written.id}` : url,
      };
    },

    async openChangeRequest(args) {
      const made = await create(args);
      // GitLab computes diff_refs after it answers the create, so a new request can arrive without a base sha; the target branch's head is what that request was opened against. The request stands by now, so a failed read leaves the sha empty for the read-back rather than reading as nothing written
      const baseSha =
        made.diff_refs?.base_sha ??
        (await branchHead(made.target_branch ?? args.base).catch(() => null));
      return {
        number: made.iid ?? 0,
        url: made.web_url ?? null,
        title: made.title ?? args.title,
        state: made.state === 'opened' ? 'open' : (made.state ?? 'open'),
        draft: made.draft === true,
        headRef: made.source_branch ?? args.head,
        headSha: made.sha ?? made.diff_refs?.head_sha ?? null,
        baseRef: made.target_branch ?? args.base,
        baseSha,
        updatedAt: made.updated_at ?? null,
      };
    },

    async requestReview({ number, reviewers, teamReviewers }) {
      if (teamReviewers?.length) {
        throw refuseSourceHostInput(
          `GitLab has no team reviewers, so \`teamReviewers\` (${teamReviewers.join(', ')}) cannot be requested on !${number} — name GitLab usernames in \`reviewers\``,
        );
      }
      const ids: number[] = [];
      for (const username of reviewers ?? []) {
        const found = await client.json<UserBody[]>('GET', `/users?username=${enc(username)}`);
        const id = found[0]?.id;
        if (!id) {
          throw refuseSourceHostInput(
            `GitLab knows no user \`${username}\`, so nobody was asked to review !${number}`,
          );
        }
        ids.push(id);
      }
      const current = await client.json<{ reviewers?: UserBody[] }>('GET', mrPath(number));
      const held = (current.reviewers ?? []).flatMap((r) => (r.id ? [r.id] : []));
      const updated = await client.json<{ reviewers?: UserBody[] }>('PUT', mrPath(number), {
        reviewer_ids: [...new Set([...held, ...ids])],
      });
      return {
        number,
        requestedReviewers: (updated.reviewers ?? []).flatMap((r) =>
          r.username ? [r.username] : [],
        ),
        requestedTeams: [],
      };
    },

    async submitReview({ number, event, body }) {
      if (event === 'REQUEST_CHANGES') {
        throw refuseSourceHostInput(
          `GitLab's REST API has no request-changes verdict, so it is refused rather than written as something near it — leave !${number} unapproved and say what has to change with \`comment\``,
        );
      }
      const mr = await client.json<MergeRequestBody>('GET', mrPath(number));
      if (event === 'APPROVE') {
        await client.json('POST', mrPath(number, '/approve'), mr.sha ? { sha: mr.sha } : {});
      }
      let written: Awaited<ReturnType<typeof note>> | null = null;
      let unwritten: string | null = null;
      try {
        written = await note(number, body);
      } catch (err) {
        // with no approval before it the note is the whole write, so its failure is the call's
        if (event !== 'APPROVE') throw err;
        unwritten = client.scrub(err instanceof Error ? err.message : String(err));
      }
      const url = mergeRequestUrl(client, number);
      return {
        reviewId: written?.id ?? null,
        state: event === 'APPROVE' ? 'approved' : 'commented',
        url: url && written ? `${url}#note_${written.id}` : url,
        submittedAt: written?.created_at ?? null,
        ...(unwritten === null
          ? {}
          : {
              note: {
                outcome: 'not-written' as const,
                reason: `GitLab took the approval of !${number} and did not take the note (${unwritten}). Do NOT submit the verdict again. Whoever holds project.write sends the note alone with \`POST /api/projects/:id/integrations/source/change-requests/${number}/comments\`.`,
              },
            }),
        reviewer: (await whoAmI()).username ?? '(the GitLab token)',
        headRef: mr.source_branch ?? '',
        number,
        repository: client.fullName,
      };
    },
  };
}
