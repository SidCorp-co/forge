import { SignJWT } from 'jose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../lib/env.js';

let base: string | null = 'https://forge.example';
vi.mock('../index.js', () => ({ resolveApiBaseUrl: () => base }));

const {
  gitRelayRequestOf,
  gitRelayUrlFor,
  readGitRelayTicket,
  relayedAskOf,
  relayedAskShapeRefusal,
  signGitRelayTicket,
} = await import('./git-relay.js');

beforeEach(() => {
  base = 'https://forge.example';
});

describe('REQ-73 BC-5: the relay passes git smart HTTP and nothing else', () => {
  it('ref discovery and fetch or push, by method and service', () => {
    expect(gitRelayRequestOf('GET', 'acme/api.git/info/refs', 'git-upload-pack')).toEqual({
      repository: 'acme/api',
      suffix: 'info/refs',
      service: 'git-upload-pack',
    });
    expect(gitRelayRequestOf('POST', 'group/sub/api.git/git-receive-pack', undefined)).toEqual({
      repository: 'group/sub/api',
      suffix: 'git-receive-pack',
      service: 'git-receive-pack',
    });
  });

  it('the dumb protocol, a browse, the wrong method or service, and a path with no owner are none', () => {
    for (const [method, rest, service] of [
      ['GET', 'acme/api.git/HEAD', undefined],
      ['GET', 'acme/api/-/raw/main/README.md', undefined],
      ['POST', 'acme/api.git/info/refs', 'git-upload-pack'],
      ['GET', 'acme/api.git/info/refs', 'git-annex'],
      ['GET', 'acme/api.git/git-upload-pack', undefined],
      ['GET', 'api.git/info/refs', 'git-upload-pack'],
    ] as const) {
      expect(gitRelayRequestOf(method, rest, service), `${method} ${rest}`).toBeNull();
    }
  });
});

describe("REQ-73 BC-5: a credential ask is the relay's only when it names core's own host under the prefix", () => {
  it('reads the upstream host and repository out of the relay path, a base path included', () => {
    expect(relayedAskOf('forge.example', 'api/git/gitlab.com/acme/api.git')).toEqual({
      host: 'gitlab.com',
      path: 'acme/api',
    });
    base = 'https://forge.example/core';
    expect(relayedAskOf('FORGE.example', '/core/api/git/gitlab.com/acme/api.git')).toEqual({
      host: 'gitlab.com',
      path: 'acme/api',
    });
  });

  it('a GitLab namespace of any depth is read whole, and the relay request names the same repository', () => {
    for (const repo of ['thanhnguyen21/sidchat', 'group/sub/deeper/api']) {
      expect(relayedAskOf('forge.example', `api/git/gitlab.com/${repo}.git`)).toEqual({
        host: 'gitlab.com',
        path: repo,
      });
      expect(gitRelayRequestOf('GET', `${repo}.git/info/refs`, 'git-upload-pack')?.repository).toBe(
        repo,
      );
    }
    expect(relayedAskOf('forge.example', 'api/git/gitlab.com/a/../b.git')).toBeNull();
    expect(gitRelayRequestOf('GET', 'a/../b.git/info/refs', 'git-upload-pack')).toBeNull();
  });

  it('another host, another prefix, no repository, or no public origin is a direct ask', () => {
    expect(relayedAskOf('gitlab.com', 'api/git/gitlab.com/acme/api.git')).toBeNull();
    expect(relayedAskOf('forge.example', 'acme/api.git')).toBeNull();
    expect(relayedAskOf('forge.example', 'api/git/gitlab.com/api.git')).toBeNull();
    base = null;
    expect(relayedAskOf('forge.example', 'api/git/gitlab.com/acme/api.git')).toBeNull();
    expect(gitRelayUrlFor('gitlab.com', 'acme/api')).toBeNull();
  });

  it('a proxied path whose part after the host is no namespace plus repository is refused by shape, never taken as a direct ask', () => {
    for (const path of [
      'api/git/gitlab.com/sidchat.git',
      'api/git/gitlab.com/a/../b.git',
      'api/git/gitlab.com/',
      'api/git/gitlab.com',
    ]) {
      expect(relayedAskShapeRefusal('forge.example', path), path).toContain('gitlab.com');
      expect(relayedAskShapeRefusal('forge.example', path), path).toContain('namespace/repo');
    }
    base = 'https://forge.example/core';
    expect(
      relayedAskShapeRefusal('forge.example', 'core/api/git/gitlab.com/sidchat.git'),
    ).not.toBeNull();
  });

  it('a well-formed proxied path, a direct ask, another host or no public origin has no shape refusal', () => {
    expect(relayedAskShapeRefusal('forge.example', 'api/git/gitlab.com/acme/api.git')).toBeNull();
    expect(relayedAskShapeRefusal('forge.example', 'acme/api.git')).toBeNull();
    expect(relayedAskShapeRefusal('gitlab.com', 'api/git/gitlab.com/sidchat.git')).toBeNull();
    base = null;
    expect(relayedAskShapeRefusal('forge.example', 'api/git/gitlab.com/sidchat.git')).toBeNull();
  });

  it('the relay URL is one spelling whatever the repository path carries', () => {
    for (const path of ['acme/api', '/acme/api.git', 'acme/api/']) {
      expect(gitRelayUrlFor('GitLab.com', path)).toBe(
        'https://forge.example/api/git/gitlab.com/acme/api.git',
      );
    }
  });
});

describe('REQ-73 BC-5: a relay ticket lasts an hour and verifies as nothing else', () => {
  it('reads back the device and binding it was signed for, and nothing once it has run out', async () => {
    const now = Date.now();
    const t = await signGitRelayTicket({ deviceId: 'd1', bindingId: 'b1' }, now);
    expect(await readGitRelayTicket(t, now + 59 * 60_000)).toEqual({
      deviceId: 'd1',
      bindingId: 'b1',
    });
    expect(await readGitRelayTicket(t, now + 61 * 60_000)).toBeNull();
    expect(await readGitRelayTicket(`${t}x`, now)).toBeNull();
  });

  it('a token signed with the same secret under another issuer is no ticket', async () => {
    const other = await new SignJWT({ bid: 'b1' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('forge')
      .setSubject('d1')
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(env.JWT_SECRET));
    expect(await readGitRelayTicket(other)).toBeNull();
  });
});
