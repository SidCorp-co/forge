// @direct-test-of packages/core/src/integrations/github/published-releases/channel.ts
// @direct-test-of packages/core/src/integrations/github/published-releases/channel-runner-head.ts
// @direct-test-of packages/core/src/devices/install-routes.ts
// @direct-test-of packages/core/src/devices/build-state.ts
// @direct-test-of packages/core/src/integrations/github/published-releases/soak-gate.ts
//
// ISS-1358: a core whose RUNNER_RELEASE_CHANNEL is `dev` serves the newest dev-channel prerelease
// (`runner-vX.Y.Z-dev.N`) and `latest.json` names its version and commit; unset, it serves main's
// line alone, as before. Both lines' releases are planted, the network is GitHub's API answered
// here, and what is read back is what a box reads: `/install/latest.json`.

import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runnerReleaseChannel } from '../../../lib/env.js';
import type { PublicRelease } from './public-releases.js';

const MAIN_SHA = 'a'.repeat(40);
const DEV_SHA = 'd'.repeat(40);
const OLD_DEV_SHA = 'e'.repeat(40);

function release(tag: string, prerelease: boolean, commit: string): PublicRelease {
  const at = (name: string) => ({
    name,
    browser_download_url: `https://github.test/${tag}/${name}`,
  });
  return {
    tag_name: tag,
    draft: false,
    prerelease,
    // read at fetch time, so a test plants its SOAK record after the releases are listed
    get assets() {
      return [
        at('forge-runner-x86_64-unknown-linux-gnu'),
        at('COMMIT'),
        at('VERSION'),
        ...((soaks[tag] ?? soakBody) === null ? [] : [at('SOAK')]),
      ];
    },
    commit,
  } as PublicRelease & { commit: string };
}

/** Newest first, as GitHub lists them: dev prereleases above main's newest release. */
const PLANTED = [
  release('runner-v0.18.0-dev.10', true, DEV_SHA),
  release('runner-v0.18.0-dev.9', true, OLD_DEV_SHA),
  release('runner-v0.17.143', false, MAIN_SHA),
  release('runner-v0.17.142', false, 'b'.repeat(40)),
];

let dir: string;
let branchesRead: string[];
let comparedFiles: string[] = [];
let soakBody: string | null = null;
let soaks: Record<string, string> = {};
let releasesStatus = 200;
let missingAssets: string[] = [];
let treeTruncated = false;

function tree(url: URL): Response {
  const [kind, commit] = (url.pathname.split('/').pop() ?? '').split('-');
  const dirEntry = (path: string, sha: string) => ({ path, type: 'tree', sha });
  if (kind === 'pkgs') {
    return Response.json({ tree: [dirEntry('runner', `runnerdir-${commit}`)] });
  }
  if (kind === 'runnerdir') {
    const under = comparedFiles.filter((f) => f.startsWith('packages/runner/'));
    return Response.json({
      truncated: treeTruncated,
      tree: under.map((f) => ({
        path: f.slice('packages/runner/'.length),
        type: 'blob',
        sha: commit,
      })),
    });
  }
  return Response.json({ tree: [dirEntry('packages', `pkgs-${kind}`)] });
}

function github(releases: PublicRelease[]) {
  branchesRead = [];
  return vi.fn(async (input: string | URL) => {
    const url = String(input);
    if (url.includes('/releases?')) {
      if (releasesStatus !== 200) return new Response('down', { status: releasesStatus });
      const page = Number(new URL(url).searchParams.get('page') ?? '1');
      return Response.json(page === 1 ? releases : []);
    }
    if (url.includes('/git/trees/')) return tree(new URL(url));
    if (url.includes('/commits?')) {
      const branch = new URL(url).searchParams.get('sha') ?? '';
      branchesRead.push(branch);
      return Response.json([{ sha: branch === 'dev' ? DEV_SHA : MAIN_SHA }]);
    }
    const hit = releases.find((r) => url.startsWith(`https://github.test/${r.tag_name}/`));
    if (!hit) return new Response('missing', { status: 404 });
    const name = url.slice(url.lastIndexOf('/') + 1);
    if (missingAssets.includes(name)) return new Response('missing', { status: 404 });
    if (name === 'SOAK') return new Response(soaks[hit.tag_name] ?? soakBody ?? '');
    const body =
      name === 'COMMIT'
        ? `${(hit as PublicRelease & { commit: string }).commit}\n`
        : `#!/bin/sh\necho "forge-runner ${hit.tag_name}"\n`;
    return new Response(body);
  });
}

async function latestJson(): Promise<Record<string, unknown>> {
  const { installRoutes } = await import('../../../devices/install-routes.js');
  const res = await installRoutes.request('http://localhost/install/latest.json');
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

beforeEach(async () => {
  comparedFiles = [];
  soakBody = null;
  soaks = {};
  releasesStatus = 200;
  missingAssets = [];
  treeTruncated = false;
  dir = await mkdtemp(join(tmpdir(), 'runner-release-'));
  vi.resetModules();
  vi.stubEnv('RUNNER_RELEASE_DIR', dir);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

describe('ISS-1358 c2: the channel a core serves its runner build from', () => {
  it('on the dev channel, latest.json names the newest dev prerelease with its commit', async () => {
    vi.stubEnv('RUNNER_RELEASE_CHANNEL', 'dev');
    vi.stubGlobal('fetch', github(PLANTED));
    const { refetchRunnerRelease } = await import('./fetch-release.js');
    await refetchRunnerRelease();
    const body = await latestJson();
    expect(body.version).toBe('0.18.0-dev.10');
    expect(body.commit).toBe(DEV_SHA);
    expect(branchesRead).toEqual(['dev']);
  });

  it('ISS-2399 c1: a dev prerelease published after the one on disk moves the served build on the next tick', async () => {
    vi.stubEnv('RUNNER_RELEASE_CHANNEL', 'dev');
    const published = PLANTED.slice(1);
    vi.stubGlobal('fetch', github(published));
    const { refetchRunnerRelease } = await import('./fetch-release.js');
    await refetchRunnerRelease();
    expect((await latestJson()).version).toBe('0.18.0-dev.9');

    published.unshift(release('runner-v0.18.0-dev.10', true, DEV_SHA));
    await refetchRunnerRelease();
    expect(await latestJson()).toMatchObject({ version: '0.18.0-dev.10', commit: DEV_SHA });
  });

  it("unset, latest.json names main's newest release alone, as before", async () => {
    vi.stubGlobal('fetch', github(PLANTED));
    const { refetchRunnerRelease } = await import('./fetch-release.js');
    await refetchRunnerRelease();
    const body = await latestJson();
    expect(body.version).toBe('0.17.143');
    expect(body.commit).toBe(MAIN_SHA);
    expect(branchesRead).toEqual(['main']);
  });

  it('a core switched to dev replaces the main build it served, and never moves backwards within its line', async () => {
    await writeFile(join(dir, 'VERSION'), '0.17.143\n');
    await writeFile(join(dir, 'COMMIT'), `${MAIN_SHA}\n`);
    vi.stubEnv('RUNNER_RELEASE_CHANNEL', 'dev');
    vi.stubGlobal('fetch', github(PLANTED));
    const first = await import('./fetch-release.js');
    await first.refetchRunnerRelease();
    expect((await readFile(join(dir, 'VERSION'), 'utf8')).trim()).toBe('0.18.0-dev.10');

    vi.resetModules();
    vi.stubGlobal('fetch', github(PLANTED.slice(1)));
    const second = await import('./fetch-release.js');
    await second.refetchRunnerRelease();
    expect((await readFile(join(dir, 'VERSION'), 'utf8')).trim()).toBe('0.18.0-dev.10');
  });

  it('a value other than main or dev is refused by name where it is read, and serves nothing', async () => {
    vi.stubEnv('RUNNER_RELEASE_CHANNEL', 'beta');
    const fetchMock = github(PLANTED);
    vi.stubGlobal('fetch', fetchMock);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { refetchRunnerRelease } = await import('./fetch-release.js');
    await refetchRunnerRelease();
    const said = warn.mock.calls.map((c) => String(c[0])).join('\n');
    warn.mockRestore();
    expect(said).toContain('RUNNER_RELEASE_CHANNEL is "beta"');
    await expect(readFile(join(dir, 'VERSION'), 'utf8')).rejects.toThrow();
  });
});

describe('runnerReleaseChannel', () => {
  it('reads main where unset and main or dev as given', () => {
    expect(runnerReleaseChannel(undefined)).toBe('main');
    expect(runnerReleaseChannel('main')).toBe('main');
    expect(runnerReleaseChannel('dev')).toBe('dev');
  });

  it('refuses any other value by name and says what is valid', () => {
    expect(() => runnerReleaseChannel('Dev')).toThrow(
      'RUNNER_RELEASE_CHANNEL is "Dev"; it takes main or dev, or is left unset for main',
    );
  });
});

describe('cmpVersion orders the dev line against main', () => {
  it.each([
    ['0.18.0-dev.1', '0.18.0', 1],
    ['0.18.0-dev.10', '0.18.0-dev.9', 1],
    ['0.18.1', '0.18.0-dev.10', 1],
    ['0.17.143', '0.18.0-dev.1', -1],
    ['0.9.10-rc.1', '0.9.10', -1],
    ['0.18.0', '0.18.0', 0],
  ])('%s against %s is %i', async (a, b, sign) => {
    const { cmpVersion } = await import('./fetch-release.js');
    expect(Math.sign(cmpVersion(a, b))).toBe(sign);
  });
});

describe('ISS-1542 (REQ-117 BC-7): a build touching login or the room sandbox waits for its soak', () => {
  const LOGIN_FILE = 'packages/runner/crates/forge-runner/src/cmd/login.rs';

  /** A box already serving the previous dev build, then the newest one fetched over it. */
  async function serveOver(releases: () => PublicRelease[]) {
    await writeFile(join(dir, 'VERSION'), '0.18.0-dev.9\n');
    await writeFile(join(dir, 'COMMIT'), `${OLD_DEV_SHA}\n`);
    vi.stubEnv('RUNNER_RELEASE_CHANNEL', 'dev');
    vi.stubGlobal('fetch', github(releases()));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { refetchRunnerRelease } = await import('./fetch-release.js');
    await refetchRunnerRelease();
    const said = warn.mock.calls.map((c) => String(c[0])).join('\n');
    warn.mockRestore();
    return { said, version: (await readFile(join(dir, 'VERSION'), 'utf8')).trim() };
  }

  it('c2: a planted build that touches login with no soak is refused by name and not served', async () => {
    comparedFiles = [LOGIN_FILE, 'README.md'];
    const { said, version } = await serveOver(() => PLANTED);
    expect(said).toContain('RUNNER_SOAK_MISSING');
    expect(said).toContain(LOGIN_FILE);
    expect(version).toBe('0.18.0-dev.9');
  });

  it('ISS-2399: a gated file past the 300 GitHub compare lists still holds the build', async () => {
    const filler = Array.from({ length: 300 }, (_, i) => `packages/core/src/f${i}.ts`);
    comparedFiles = [...filler, LOGIN_FILE];
    const { said, version } = await serveOver(() => PLANTED);
    expect(said).toContain('RUNNER_SOAK_MISSING');
    expect(said).toContain(LOGIN_FILE);
    expect(version).toBe('0.18.0-dev.9');
  });

  it('ISS-2399: a runner tree GitHub truncates is refused by name, and the build is not served', async () => {
    treeTruncated = true;
    const { said, version } = await serveOver(() => PLANTED);
    expect(said).toContain('RUNNER_INSTALL_FAILED');
    expect(said).toContain('truncated');
    expect(version).toBe('0.18.0-dev.9');
  });

  it('a soak that is not a pass, or names another build, is refused by name', async () => {
    comparedFiles = [LOGIN_FILE];
    soakBody = JSON.stringify({ verdict: 'fail', build: '0.18.0-dev.10', sha: DEV_SHA });
    expect((await serveOver(() => PLANTED)).said).toContain('RUNNER_SOAK_NOT_PASS');
    soakBody = JSON.stringify({ verdict: 'pass', build: '0.18.0-dev.9', sha: OLD_DEV_SHA });
    expect((await serveOver(() => PLANTED)).said).toContain('RUNNER_SOAK_OTHER_BUILD');
    soakBody = 'not json';
    expect((await serveOver(() => PLANTED)).said).toContain('RUNNER_SOAK_UNREADABLE');
  });

  it('c1: the same build is served once its soak is recorded as a pass', async () => {
    comparedFiles = [LOGIN_FILE];
    soakBody = JSON.stringify({ verdict: 'pass', build: '0.18.0-dev.10', sha: DEV_SHA });
    const { said, version } = await serveOver(() => PLANTED);
    expect(said).toBe('');
    expect(version).toBe('0.18.0-dev.10');
  });

  it('a build touching neither is served with no soak', async () => {
    comparedFiles = ['packages/runner/crates/runner-agent/src/other.rs'];
    expect((await serveOver(() => PLANTED)).version).toBe('0.18.0-dev.10');
  });

  it('a served build with no COMMIT cannot be diffed, so the next build is held', async () => {
    await writeFile(join(dir, 'VERSION'), '0.18.0-dev.9\n');
    vi.stubEnv('RUNNER_RELEASE_CHANNEL', 'dev');
    vi.stubGlobal('fetch', github(PLANTED));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { refetchRunnerRelease } = await import('./fetch-release.js');
    await refetchRunnerRelease();
    expect(String(warn.mock.calls.map((c) => c[0]))).toContain('RUNNER_SOAK_MISSING');
    warn.mockRestore();
  });

  it('every declared gated path prefix still matches a tracked runner file', async () => {
    const { SOAK_GATED_PATHS } = await import('./soak-gate.js');
    const tracked = execFileSync('git', ['ls-files', 'packages/runner'], {
      encoding: 'utf8',
      cwd: join(__dirname, '../../../../../..'),
    }).split('\n');
    for (const prefix of SOAK_GATED_PATHS) {
      expect(
        tracked.some((f) => f.startsWith(prefix)),
        prefix,
      ).toBe(true);
    }
  });
});

describe('ISS-2385: the dev line moves past a held build, and a refetch that serves nothing says why', () => {
  const LOGIN_FILE = 'packages/runner/crates/forge-runner/src/cmd/judge_login.rs';
  const NEWEST_SHA = 'c'.repeat(40);
  const LINE = [release('runner-v0.18.0-dev.11', true, NEWEST_SHA), ...PLANTED.slice(0, 2)];

  async function tick(releases: PublicRelease[]) {
    vi.resetModules();
    vi.stubGlobal('fetch', github(releases));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { refetchRunnerRelease, cmpVersion } = await import('./fetch-release.js');
    await refetchRunnerRelease();
    warn.mockRestore();
    const { provideDevicesPorts } = await import('../../../devices/ports.js');
    provideDevicesPorts({ cmpVersion, channelRunnerHead: () => null } as unknown as Parameters<
      typeof provideDevicesPorts
    >[0]);
    const { annotateDeviceBuilds } = await import('../../../devices/build-state.js');
    const [row] = await annotateDeviceBuilds([
      { agentVersion: '0.18.0-dev.8', agentCommit: 'b'.repeat(40) },
    ]);
    return { served: (await readFile(join(dir, 'VERSION'), 'utf8')).trim(), row };
  }

  beforeEach(async () => {
    vi.stubEnv('RUNNER_RELEASE_CHANNEL', 'dev');
    await writeFile(join(dir, 'VERSION'), '0.18.0-dev.9\n');
    await writeFile(join(dir, 'COMMIT'), `${OLD_DEV_SHA}\n`);
  });

  it('c1: a soaked build is served though a newer unsoaked one was cut after it, and the newer follows once it changes nothing gated', async () => {
    comparedFiles = [LOGIN_FILE];
    soaks['runner-v0.18.0-dev.10'] = JSON.stringify({
      verdict: 'pass',
      build: '0.18.0-dev.10',
      sha: DEV_SHA,
    });
    const first = await tick(LINE);
    expect(first.served).toBe('0.18.0-dev.10');
    expect(first.row?.runnerReleaseHold?.code).toBe('RUNNER_SOAK_MISSING');
    expect(first.row?.runnerReleaseHold?.version).toBe('0.18.0-dev.11');

    comparedFiles = ['packages/runner/crates/runner-agent/src/other.rs'];
    const second = await tick(LINE);
    expect(second.served).toBe('0.18.0-dev.11');
    expect(second.row?.runnerReleaseHold).toBeNull();
    await expect(readFile(join(dir, 'REFETCH.json'), 'utf8')).rejects.toThrow();
  });

  it('c2: a held newest build is named on the box build state, not only in the log', async () => {
    comparedFiles = [LOGIN_FILE];
    const { served, row } = await tick(LINE);
    expect(served).toBe('0.18.0-dev.9');
    expect(row?.runnerReleaseState).toBe('behind');
    expect(row?.agentOutdated).toBe(true);
    expect(row?.agentBuildDetail).toContain(
      'runner 0.18.0-dev.8 is behind the published 0.18.0-dev.9',
    );
    expect(row?.agentBuildDetail).toContain('RUNNER_SOAK_MISSING');
    expect(row?.agentBuildDetail).toContain(LOGIN_FILE);
  });

  it('c2: the feed a box and its master read (`update --check`) names the held build, its code and the SOAK record that ends it', async () => {
    comparedFiles = [LOGIN_FILE];
    await tick(LINE);
    const body = await latestJson();
    expect(body.version).toBe('0.18.0-dev.9');
    expect(body.hold).toMatchObject({ version: '0.18.0-dev.11', code: 'RUNNER_SOAK_MISSING' });
    const detail = String((body.hold as { detail: unknown }).detail);
    expect(detail).toContain(LOGIN_FILE);
    expect(detail).toContain('runner-v0.18.0-dev.11 has no SOAK asset');
    expect(detail).toContain('"verdict":"pass","build":"0.18.0-dev.11"');

    comparedFiles = ['packages/runner/crates/runner-agent/src/other.rs'];
    await tick(LINE);
    const served = await latestJson();
    expect(served.version).toBe('0.18.0-dev.11');
    expect(served).not.toHaveProperty('hold');
  });

  it('c2: a refetch that cannot read GitHub, or cannot install the build, is named on the box build state', async () => {
    releasesStatus = 503;
    const unread = await tick(LINE);
    expect(unread.served).toBe('0.18.0-dev.9');
    expect(unread.row?.runnerReleaseHold?.code).toBe('RUNNER_REFETCH_FAILED');
    expect(unread.row?.runnerReleaseState).toBe('unknown');
    expect(unread.row?.agentBuildDetail).toContain('GitHub releases API 503');

    releasesStatus = 200;
    missingAssets = ['forge-runner-x86_64-unknown-linux-gnu'];
    const uninstalled = await tick(LINE);
    expect(uninstalled.served).toBe('0.18.0-dev.9');
    expect(uninstalled.row?.runnerReleaseHold).toMatchObject({
      code: 'RUNNER_INSTALL_FAILED',
      version: '0.18.0-dev.11',
    });
    expect(uninstalled.row?.agentBuildDetail).toContain(
      'download forge-runner-x86_64-unknown-linux-gnu: 404',
    );
  });

  it('c2: a full disk that loses the note too still names the cause, over the older one on disk', async () => {
    await writeFile(
      join(dir, 'REFETCH.json'),
      JSON.stringify({ version: null, code: 'RUNNER_REFETCH_FAILED', detail: 'an older cause' }),
    );
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.doMock('node:fs/promises', () => ({
      ...real,
      writeFile: async (path: string) => {
        throw new Error(`ENOSPC: no space left on device, write '${path}'`);
      },
    }));
    try {
      const { row } = await tick(LINE);
      expect(row?.runnerReleaseHold?.code).toBe('RUNNER_INSTALL_FAILED');
      expect(row?.agentBuildDetail).toContain('ENOSPC');
      const body = await latestJson();
      expect(body.hold).toMatchObject({ code: 'RUNNER_INSTALL_FAILED' });
    } finally {
      vi.doUnmock('node:fs/promises');
    }
  });
});
