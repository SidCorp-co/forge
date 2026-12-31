/**
 * Reads of a public GitHub repository with no connection behind them: the runner's own releases
 * and pinned tool downloads. Imports nothing but the platform, because the image build runs it
 * before anything else exists.
 */

const USER_AGENT = 'forge-core-release-fetch';

interface PublicReleaseAsset {
  name: string;
  browser_download_url: string;
}

export interface PublicRelease {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  assets: PublicReleaseAsset[];
}

/** The headers every read of GitHub's public API sends; the instance's token where one is set. */
export function publicApiHeaders(): Record<string, string> {
  const h: Record<string, string> = {
    'user-agent': USER_AGENT,
    accept: 'application/vnd.github+json',
  };
  const token = process.env.RUNNER_RELEASE_GITHUB_TOKEN || process.env.GITHUB_TOKEN;
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}

/** One page of `repo`'s releases, newest first; an empty page is the end of the list. */
export async function listRepoReleases(repo: string, page = 1): Promise<PublicRelease[]> {
  const res = await fetch(
    `https://api.github.com/repos/${repo}/releases?per_page=50&page=${page}`,
    {
      headers: publicApiHeaders(),
    },
  );
  if (!res.ok) throw new Error(`GitHub releases API ${res.status}`);
  return (await res.json()) as PublicRelease[];
}

/** The newest commit touching `path` on `branch`; throws naming what it could not read. */
export async function latestCommitUnder(
  repo: string,
  branch: string,
  path: string,
): Promise<string> {
  const url =
    `https://api.github.com/repos/${repo}/commits` +
    `?sha=${encodeURIComponent(branch)}&path=${encodeURIComponent(path)}&per_page=1`;
  const res = await fetch(url, { headers: publicApiHeaders() });
  if (!res.ok) throw new Error(`GitHub commits API ${res.status}`);
  const rows = (await res.json()) as Array<{ sha?: unknown }>;
  const sha = Array.isArray(rows) ? rows[0]?.sha : undefined;
  if (typeof sha !== 'string' || sha.length === 0) {
    throw new Error(`no commit under ${path} on ${branch}`);
  }
  return sha;
}

interface TreeEntry {
  path: string;
  type: string;
  sha: string;
}

async function readTree(repo: string, ref: string, recursive = false): Promise<TreeEntry[]> {
  const url = `https://api.github.com/repos/${repo}/git/trees/${ref}${recursive ? '?recursive=1' : ''}`;
  const res = await fetch(url, { headers: publicApiHeaders() });
  if (!res.ok) throw new Error(`GitHub trees API ${res.status} for ${ref}`);
  const body = (await res.json()) as { tree?: TreeEntry[]; truncated?: boolean };
  if (!body.tree || body.truncated) throw new Error(`GitHub truncated the tree ${ref}`);
  return body.tree;
}

/** Every file under `dir` at `commit`, path to blob id; empty where the commit has no `dir`. */
async function filesUnder(repo: string, commit: string, dir: string): Promise<Map<string, string>> {
  let ref = commit;
  for (const name of dir.split('/')) {
    const next = (await readTree(repo, ref)).find((e) => e.path === name && e.type === 'tree');
    if (!next) return new Map();
    ref = next.sha;
  }
  const entries = await readTree(repo, ref, true);
  return new Map(entries.filter((e) => e.type !== 'tree').map((e) => [`${dir}/${e.path}`, e.sha]));
}

/**
 * Every file under `dir` that differs between two commits of `repo`, read from the trees because
 * the compare API stops listing at 300 files. Throws naming what it could not read.
 */
export async function changedPathsBetween(
  repo: string,
  base: string,
  head: string,
  dir: string,
): Promise<string[]> {
  const before = await filesUnder(repo, base, dir);
  const after = await filesUnder(repo, head, dir);
  const all = [...new Set([...before.keys(), ...after.keys()])];
  return all.filter((p) => before.get(p) !== after.get(p)).sort();
}

export function releaseDownloadUrl(repo: string, tag: string, name: string): string {
  return `https://github.com/${repo}/releases/download/${tag}/${name}`;
}

type AssetDownload = { ok: true; bytes: Buffer } | { ok: false; status: number };

export async function downloadReleaseAsset(
  url: string,
  opts: { timeoutMs?: number } = {},
): Promise<AssetDownload> {
  const res = await fetch(url, {
    headers: { 'user-agent': USER_AGENT },
    redirect: 'follow',
    ...(opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : {}),
  });
  if (!res.ok) return { ok: false, status: res.status };
  return { ok: true, bytes: Buffer.from(await res.arrayBuffer()) };
}
