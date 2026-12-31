import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { pathToFileURL } from 'node:url';
import { unwrittenRefetch } from '../../../lib/unwritten-refetch.js';
import { channelOfVersion, type RunnerReleaseChannel, servedRunnerChannel } from './channel.js';
import { refreshChannelRunnerHead } from './channel-runner-head.js';
import {
  downloadReleaseAsset,
  listRepoReleases,
  type PublicRelease as Release,
} from './public-releases.js';
import { assertSoaked, SOAK_ASSET, type SoakHold } from './soak-gate.js';

const REPO = process.env.RUNNER_RELEASE_REPO ?? 'SidCorp-co/forge';
const TAG_PREFIX = 'runner-v';
const ASSET_PREFIX = 'forge-runner-';
// Published beside VERSION by runner-release.yml: what tells two builds that share
// a version number apart.
const COMMIT_ASSET = 'COMMIT';

/** How far down GitHub's newest-first release list a channel's newest release is looked for. */
const MAX_PAGES = 5;

/**
 * The ordering key of a version: X.Y.Z as numbers, then its rank among builds of that X.Y.Z — a
 * pre-release such as `-rc.1` below the release, and a dev-line build `-dev.N` ABOVE it, because a
 * dev build is that release plus what landed on `dev` since (ISS-1358) — then the pre-release's
 * identifiers, numeric ones as numbers and below alphanumeric ones. The runner orders versions the
 * same way (`runner-update`'s `is_newer`).
 */
function precedence(v: string): { xyz: number[]; rank: number; idents: (number | string)[] } {
  const bare = (v.trim().replace(/^v/, '').split('+')[0] ?? '').trim();
  const dash = bare.indexOf('-');
  const core = dash === -1 ? bare : bare.slice(0, dash);
  const pre = dash === -1 ? null : bare.slice(dash + 1);
  const xyz = core.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const idents = (pre ?? '')
    .split('.')
    .filter((p) => p !== '')
    .map((p) => (/^\d+$/.test(p) ? Number(p) : p));
  const rank = pre === null ? 1 : idents[0] === 'dev' ? 2 : 0;
  return { xyz, rank, idents };
}

function cmpIdent(a: number | string | undefined, b: number | string | undefined): number {
  if (a === b) return 0;
  if (a === undefined) return -1;
  if (b === undefined) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'number') return -1;
  if (typeof b === 'number') return 1;
  return a < b ? -1 : 1;
}

/** Compare two versions by [`precedence`]; >0 if a>b, <0 if a<b, 0 if equal. */
export function cmpVersion(a: string, b: string): number {
  const pa = precedence(a);
  const pb = precedence(b);
  for (let i = 0; i < Math.max(pa.xyz.length, pb.xyz.length, 3); i++) {
    const d = (pa.xyz[i] ?? 0) - (pb.xyz[i] ?? 0);
    if (d !== 0) return d;
  }
  if (pa.rank !== pb.rank) return pa.rank - pb.rank;
  for (let i = 0; i < Math.max(pa.idents.length, pb.idents.length); i++) {
    const d = cmpIdent(pa.idents[i], pb.idents[i]);
    if (d !== 0) return d;
  }
  return 0;
}

/** Strip the `runner-v` tag prefix to the bare version, e.g. `runner-v0.2.11` → `0.2.11`. */
function tagToVersion(tag: string): string {
  return tag.startsWith(TAG_PREFIX) ? tag.slice(TAG_PREFIX.length) : tag;
}

/**
 * Whether `r` is a release of `channel`'s line: on `main`, a published `runner-vX.Y.Z`; on `dev`, a
 * published prerelease `runner-vX.Y.Z-dev.N`. Drafts and every other tag are on neither.
 */
function onChannel(r: Release, channel: RunnerReleaseChannel): boolean {
  if (r.draft || !r.tag_name.startsWith(TAG_PREFIX)) return false;
  const line = channelOfVersion(tagToVersion(r.tag_name));
  return channel === 'dev' ? r.prerelease && line === 'dev' : !r.prerelease && line === 'main';
}

/** The release's `COMMIT` asset, trimmed, or null where it published none. */
async function fetchCommitAsset(release: Release): Promise<string | null> {
  const asset = release.assets.find((a) => a.name === COMMIT_ASSET);
  if (!asset) return null;
  const got = await downloadReleaseAsset(asset.browser_download_url);
  if (!got.ok) throw new Error(`download ${COMMIT_ASSET}: ${got.status}`);
  return got.bytes.toString('utf8').trim() || null;
}

/** `channel`'s line, newest first, from the first page of GitHub's list holding any of it. */
async function lineReleases(channel: RunnerReleaseChannel): Promise<Release[]> {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const releases = await listRepoReleases(REPO, page);
    const line = releases.filter((r) => onChannel(r, channel));
    if (line.length > 0 || releases.length === 0) {
      return line.sort((a, b) => cmpVersion(tagToVersion(b.tag_name), tagToVersion(a.tag_name)));
    }
  }
  return [];
}

/**
 * Whether the build on disk already answers for `channel`: the same version, or a higher one of
 * the same line, so a stale read never moves a line backwards. A build of the other line is
 * replaced, which is what switching a core's channel means.
 */
function servesAlready(current: string, version: string, channel: RunnerReleaseChannel): boolean {
  if (current === version) return true;
  return channelOfVersion(current) === channel && cmpVersion(current, version) >= 0;
}

interface RefetchHold {
  version: string | null;
  code:
    | SoakHold['code']
    | 'RUNNER_RELEASE_NONE'
    | 'RUNNER_RELEASE_NO_ASSETS'
    | 'RUNNER_INSTALL_FAILED'
    | 'RUNNER_REFETCH_FAILED';
  detail: string;
}

const REFETCH_RECORD = 'REFETCH.json';

async function recordRefetch(dir: string, hold: RefetchHold | null): Promise<void> {
  unwrittenRefetch.record = null;
  if (hold === null) return rm(join(dir, REFETCH_RECORD), { force: true });
  const record = `${JSON.stringify({ ...hold, at: new Date().toISOString() })}\n`;
  const tmp = join(dir, `${REFETCH_RECORD}.${process.pid}.tmp`);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(tmp, record, 'utf8');
    await rename(tmp, join(dir, REFETCH_RECORD));
  } catch (err) {
    unwrittenRefetch.record = record;
    await rm(tmp, { force: true });
    throw err;
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function install(
  dir: string,
  release: Release,
  version: string,
): Promise<Omit<RefetchHold, 'version'> | null> {
  const commit = await fetchCommitAsset(release);
  const hold = await assertSoaked(REPO, release, version, commit, dir);
  if (hold) return hold;

  await mkdir(dir, { recursive: true });
  const assets = release.assets.filter((a) => a.name.startsWith(ASSET_PREFIX));
  if (assets.length === 0) {
    return {
      code: 'RUNNER_RELEASE_NO_ASSETS',
      detail: `${release.tag_name} publishes no ${ASSET_PREFIX}* asset to serve`,
    };
  }

  for (const asset of assets) {
    const got = await downloadReleaseAsset(asset.browser_download_url);
    if (!got.ok) throw new Error(`download ${asset.name}: ${got.status}`);
    const buf = got.bytes;
    // Write to a temp name then rename so a crash mid-download can't leave a
    // truncated binary that the install route would serve + hash.
    const tmp = join(dir, `${asset.name}.tmp`);
    await writeFile(tmp, buf, { mode: 0o755 });
    await rename(tmp, join(dir, asset.name));
    console.log(`[runner-release] fetched ${asset.name} (${buf.length} bytes)`);
  }

  // A stale COMMIT beside a fresh VERSION is an identity belonging to neither, and
  // every box would be compared against a commit nothing shipped.
  if (commit) {
    await writeFile(join(dir, COMMIT_ASSET), `${commit}\n`, 'utf8');
  } else {
    await rm(join(dir, COMMIT_ASSET), { force: true });
    console.log(`[runner-release] ${release.tag_name} published no ${COMMIT_ASSET} asset`);
  }

  // Write VERSION last — the install route keys "published?" off this file.
  await writeFile(join(dir, 'VERSION'), `${version}\n`, 'utf8');
  console.log(`[runner-release] published runner ${version} (${commit ?? 'no commit'}) to ${dir}`);
  return null;
}

/** The newest build, else the newest soaked one above the served: dev cuts outrun a soak (ISS-2385). */
async function refetch(dir: string): Promise<RefetchHold | null> {
  const channel = servedRunnerChannel();
  const line = await lineReleases(channel);
  const newest = line[0];
  if (!newest) {
    return {
      version: null,
      code: 'RUNNER_RELEASE_NONE',
      detail: `${REPO} publishes no ${channel}-channel runner-v* release`,
    };
  }

  const current = await readFile(join(dir, 'VERSION'), 'utf8')
    .then((s) => s.trim())
    .catch(() => '');
  const above = (r: Release) =>
    !current || !servesAlready(current, tagToVersion(r.tag_name), channel);
  if (!above(newest)) {
    const latest = tagToVersion(newest.tag_name);
    console.log(`[runner-release] up to date (have ${current}, latest ${channel} ${latest})`);
    return null;
  }

  const soaked = line
    .slice(1)
    .filter((r) => above(r) && r.assets.some((a) => a.name === SOAK_ASSET));
  let held: RefetchHold | null = null;
  for (const release of [newest, ...soaked]) {
    const version = tagToVersion(release.tag_name);
    const kept = await install(dir, release, version).catch((err: unknown) => ({
      code: 'RUNNER_INSTALL_FAILED' as const,
      detail: `runner ${version} could not be installed: ${message(err)}`,
    }));
    if (kept === null) return held;
    console.warn(`[runner-release] not served: ${kept.code}: ${kept.detail}`);
    held ??= { version, ...kept };
  }
  return held;
}

async function run(): Promise<void> {
  const dir = process.env.RUNNER_RELEASE_DIR;
  if (!dir) {
    console.log('[runner-release] RUNNER_RELEASE_DIR unset — skipping runner asset fetch');
    return;
  }
  const hold = await refetch(dir).catch((err: unknown): RefetchHold => {
    const detail = `the runner refetch could not read what to serve: ${message(err)}`;
    console.warn(`[runner-release] RUNNER_REFETCH_FAILED: ${detail}`);
    return { version: null, code: 'RUNNER_REFETCH_FAILED', detail };
  });
  await recordRefetch(dir, hold);
}

/** Whether this core serves runner builds from its own disk, and so keeps them fresh. */
export function servesRunnerReleases(): boolean {
  return Boolean(process.env.RUNNER_RELEASE_DIR);
}

/**
 * The process timer (`timer-registry.ts`): `main`'s runner head rides the same tick, the other half
 * of what a box is compared against, read once per tick rather than per request.
 */
export async function refetchRunnerRelease(): Promise<void> {
  await refreshChannelRunnerHead();
  await run().catch((err: unknown) => {
    console.warn(`[runner-release] periodic refetch skipped: ${message(err)}`);
  });
}

// Only when run directly (the image's boot fetch), never on a test's import.
const isMain = argv[1] && import.meta.url === pathToFileURL(argv[1]).href;
if (isMain) {
  run()
    .catch((err) => {
      // Never block core boot on a release-fetch failure.
      console.warn(`[runner-release] skipped: ${err instanceof Error ? err.message : String(err)}`);
    })
    .finally(() => {
      // Explicit clean exit so `&&` in the container CMD proceeds to the server.
      process.exit(0);
    });
}
