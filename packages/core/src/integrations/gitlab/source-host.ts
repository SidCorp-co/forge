import { createHash } from 'node:crypto';
import type {
  HostCommitFiles,
  HostCompare,
  HostFileChange,
  HostFileCompare,
  SourceHost,
  SourceHostFactory,
  WaitingCommit,
} from '../source-host/index.js';
import { SourceHostCallError } from '../source-host/index.js';
import { gitlabAgentVerbs } from './agent-verbs.js';
import { gitlabChangeRequestVerbs } from './change-requests.js';
import { gitlabCheckVerbs } from './check-jobs.js';
import { buildGitLabClient, type GitLabClient } from './client.js';
import { GITLAB_MERGE_METHODS, mergeGitLabMergeRequest } from './merge.js';
import { gitlabBindingReports } from './report.js';
import { tagGitLabCommit } from './tags.js';
import { type GitLabConfig, type GitLabSecrets, gitlabHostOf } from './types.js';

const REFS_MAX_PAGES = 20;
/** How GitLab writes a merge request's iid: `!12`. */
const MR_SIGIL = '!';

interface CommitBody {
  id?: string;
  message?: string;
  committed_date?: string | null;
  parent_ids?: string[];
}

interface CompareBody {
  commits?: CommitBody[];
  diffs?: Array<{
    old_path?: string;
    new_path?: string;
    new_file?: boolean;
    deleted_file?: boolean;
    renamed_file?: boolean;
  }>;
}

const enc = encodeURIComponent;

const FULL_SHA = /^[0-9a-f]{40}$/;
/** The compares kept per process: two commits' compare never changes, so it is asked once. */
const COMPARES_KEPT = 256;
const compares = new Map<string, Promise<CompareBody>>();

/**
 * The compare of `from..to`, asked of GitLab once per process where both are full commit shas
 * (ISS-1144, FB-582: the connection's request budget went on compares of pairs it had already read,
 * dev core drawing 2,524 in ten minutes on 2026-10-30, and a master's change-request read stayed
 * refused 429 for 23 hours). Two asks of one pair at once share the one call; a failed ask is not
 * kept. A branch or a short sha moves, so it is asked every time.
 */
function compareBody(client: GitLabClient, from: string, to: string): Promise<CompareBody> {
  const ask = () =>
    client.json<CompareBody>(
      'GET',
      client.project(`/repository/compare?from=${enc(from)}&to=${enc(to)}`),
    );
  if (!FULL_SHA.test(from) || !FULL_SHA.test(to)) return ask();
  const key = `${client.baseUrl}|${client.fullName}|${from}|${to}`;
  const kept = compares.get(key);
  if (kept) return kept;
  if (compares.size >= COMPARES_KEPT) compares.delete(compares.keys().next().value as string);
  const read = ask();
  compares.set(key, read);
  read.catch(() => {
    if (compares.get(key) === read) compares.delete(key);
  });
  return read;
}

/** Test seam: forget every kept compare. */
export function clearGitLabCompares(): void {
  compares.clear();
}

function notFound(err: unknown): boolean {
  return err instanceof SourceHostCallError && err.phase === 'request' && err.status === 404;
}

/**
 * Whether two commits carry one tree, read through GitLab's straight compare (`from..to`, no merge
 * base): no diff between them is the same tree. A compare GitLab cut short answers nothing.
 */
export async function gitlabSameTree(client: GitLabClient, a: string, b: string): Promise<boolean> {
  const read = await client.json<CompareBody & { compare_timeout?: boolean }>(
    'GET',
    client.project(`/repository/compare?from=${enc(a)}&to=${enc(b)}&straight=true`),
  );
  if (read.compare_timeout === true || !Array.isArray(read.diffs)) {
    throw new SourceHostCallError(
      200,
      `${client.fullName} answered the compare of ${a} and ${b} ${read.compare_timeout ? 'timed out' : 'with no diffs list'}`,
    );
  }
  return read.diffs.length === 0;
}

/** The GitLab host over one binding's client. */
function gitlabSourceHostOf(client: GitLabClient): SourceHost {
  const commitsBetween = async (from: string, to: string): Promise<CommitBody[]> =>
    (await compareBody(client, from, to)).commits ?? [];
  const branchHead = async (branch: string): Promise<string> => {
    const read = await client.json<{ commit?: { id?: string } }>(
      'GET',
      client.project(`/repository/branches/${enc(branch)}`),
    );
    const sha = read.commit?.id;
    if (!sha)
      throw new SourceHostCallError(200, `${client.fullName} answered no commit for ${branch}`);
    return sha;
  };

  const compare = async (base: string, head: string): Promise<HostCompare> => {
    const [ahead, behind] = await Promise.all([
      commitsBetween(base, head),
      commitsBetween(head, base),
    ]);
    if (ahead.length === 0 && behind.length === 0) return 'identical';
    if (behind.length === 0) return 'ahead';
    if (ahead.length === 0) return 'behind';
    return 'diverged';
  };
  const compareFiles = async (base: string, head: string): Promise<HostFileCompare> => {
    const [status, read] = await Promise.all([
      compare(base, head),
      compareBody(client, base, head),
    ]);
    if (!Array.isArray(read.diffs)) return { why: `${client.fullName} answered no file list` };
    const named = (p: unknown): p is string => typeof p === 'string' && p !== '';
    if (read.diffs.some((d) => !named(d.new_path) || !named(d.old_path)))
      return { why: 'the compare answered a file entry with no name' };
    const changes = read.diffs.flatMap((d): HostFileChange[] => {
      const path = d.new_path as string;
      if (d.renamed_file) {
        return [
          { path: d.old_path as string, change: 'removed' },
          { path, change: 'added' },
        ];
      }
      if (d.new_file) return [{ path, change: 'added' }];
      if (d.deleted_file) return [{ path: d.old_path as string, change: 'removed' }];
      return [{ path, change: 'changed' }];
    });
    return {
      status,
      files: [...new Set(read.diffs.flatMap((d) => [d.new_path, d.old_path].filter(named)))],
      changes,
    };
  };

  return {
    provider: 'gitlab',
    bindingId: client.bindingId,
    fullName: client.fullName,
    host: client.host,
    words: { changeRequest: 'merge request', sigil: MR_SIGIL, mergeMethods: GITLAB_MERGE_METHODS },

    async readCommit(ref) {
      let read: CommitBody;
      try {
        read = await client.json<CommitBody>(
          'GET',
          client.project(`/repository/commits/${enc(ref)}`),
        );
      } catch (err) {
        if (notFound(err)) return null;
        throw err;
      }
      if (!read.id)
        throw new SourceHostCallError(200, `${client.fullName} answered no sha for ${ref}`);
      return {
        sha: read.id.toLowerCase(),
        message: read.message ?? '',
        committedAt: read.committed_date ?? null,
      };
    },

    branchHead,

    compare,

    compareFiles,

    async commitFiles(sha): Promise<HostCommitFiles> {
      const commit = await client.json<CommitBody>(
        'GET',
        client.project(`/repository/commits/${enc(sha)}`),
      );
      const parent = commit.parent_ids?.[0];
      if (!parent) return { why: `${sha} has no parent to diff it against` };
      const read = await compareFiles(parent, sha);
      return 'why' in read ? read : { files: read.files, changes: read.changes };
    },

    sameTree: (a, b) => gitlabSameTree(client, a, b),

    async branchContains(branch, sha) {
      const refs = await client.pages<{ type?: string; name?: string }>(
        client.project(`/repository/commits/${enc(sha)}/refs?type=branch`),
        REFS_MAX_PAGES,
      );
      return refs.some((r) => r.name === branch);
    },

    async readRange(base, head) {
      try {
        const commits: WaitingCommit[] = (await commitsBetween(base, head)).flatMap((c) =>
          c.id ? [{ sha: c.id, message: c.message ?? '', parents: c.parent_ids ?? [] }] : [],
        );
        return { ok: true, commits, complete: true };
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : String(err) };
      }
    },

    async readFile(path, ref, maxBytes) {
      let file: { size?: number; encoding?: string; content?: string; blob_id?: string };
      try {
        file = await client.json(
          'GET',
          client.project(`/repository/files/${enc(path)}?ref=${enc(ref)}`),
        );
      } catch (err) {
        if (notFound(err)) return { missing: `${path} does not exist at ${ref}` };
        throw err;
      }
      if ((file.size ?? 0) > maxBytes) {
        return {
          missing: `${path} at ${ref} is ${file.size} bytes, over the ${maxBytes} an artifact may be`,
        };
      }
      if (file.encoding !== 'base64' || typeof file.content !== 'string' || !file.blob_id) {
        throw new Error(
          `GitLab served ${path} at ${ref} with encoding ${file.encoding ?? 'none'} and blob ${file.blob_id ?? 'none'}`,
        );
      }
      const bytes = Buffer.from(file.content, 'base64');
      const git = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
      if (git !== file.blob_id) {
        throw new Error(
          `blob ${file.blob_id} hashed to ${git}; the bytes GitLab served are not the file it named`,
        );
      }
      return bytes.toString('utf8');
    },

    ...gitlabAgentVerbs(client, branchHead),
    ...gitlabCheckVerbs(client),
    ...gitlabChangeRequestVerbs(client),
    merge: (args) => mergeGitLabMergeRequest(client, args),
    tagCommit: (args) => tagGitLabCommit(client, args),
    // GitLab runs one pipeline per commit and names no workflow, so a repository on it has none of
    // any name: the answer the face gives for a workflow a repository does not hold
    lastWorkflowRun: async () => null,
  };
}

export const gitlabSourceHost: SourceHostFactory = {
  label: 'GitLab',
  sigil: MR_SIGIL,
  hostOf: gitlabHostOf,
  reach: async ({ namespace, bound }) => {
    const group = `${namespace.toLowerCase()}/`;
    const used = bound.some(
      (c) => typeof c.projectPath === 'string' && c.projectPath.toLowerCase().startsWith(group),
    );
    return used ? `another binding of it already reaches ${namespace}` : null;
  },
  build: ({ bindingId, config, secrets, background }) =>
    gitlabSourceHostOf(
      buildGitLabClient({
        bindingId,
        config: config as GitLabConfig,
        secrets: secrets as GitLabSecrets,
        ...(background ? { background } : {}),
      }),
    ),
  listBindings: gitlabBindingReports,
};
