import { repositoryPathOf } from '../../lib/repository-path.js';
import type { MintedGitCredential } from '../index.js';
import { mintInstallationToken } from './octokit.js';
import { githubHostOf } from './source-host.js';
import { GITHUB_API_BASE, type GitHubConfig, type GitHubSecrets } from './types.js';

/** `owner/repo` out of git's helper path, or null for anything that is not exactly two segments. */
function parseRepoPath(raw: string): { owner: string; repo: string } | null {
  const [owner, repo, ...more] = repositoryPathOf(raw)?.split('/') ?? [];
  return owner && repo && more.length === 0 ? { owner, repo } : null;
}

const GIT_PERMISSIONS = { contents: 'write' } as const;

/**
 * A GitHub binding serves git an installation token for its own repository: an hour long, minted per
 * ask, so nothing on the box outlives the binding.
 */
export const githubGitCredential: MintedGitCredential = {
  kind: 'minted',
  serves: (config) => typeof config.installationId === 'number',
  reaches(config, host, path) {
    const parsed = parseRepoPath(path);
    const { owner, repo } = config as GitHubConfig;
    return (
      parsed !== null &&
      typeof owner === 'string' &&
      typeof repo === 'string' &&
      githubHostOf(config) === host.toLowerCase() &&
      parsed.owner.toLowerCase() === owner.toLowerCase() &&
      parsed.repo.toLowerCase() === repo.toLowerCase()
    );
  },
  repositoryOf(config) {
    const { owner, repo } = config as GitHubConfig;
    return `${owner ?? '?'}/${repo ?? '?'}`;
  },
  hostsOf(config) {
    const api = typeof config.apiBaseUrl === 'string' ? config.apiBaseUrl : GITHUB_API_BASE;
    return [githubHostOf(config), new URL(api).host.toLowerCase()];
  },
  async mint({ config, secrets }) {
    const c = config as GitHubConfig;
    const s = secrets as GitHubSecrets;
    if (!c.installationId) {
      throw new Error(
        `${c.owner}/${c.repo} is bound but the App is not installed for that binding — install it on the account that owns ${c.owner}`,
      );
    }
    if (!s.appId || !s.privateKey) {
      throw new Error(`the connection behind ${c.owner}/${c.repo} holds no GitHub App credential`);
    }
    if (!c.owner || !c.repo) {
      throw new Error(
        `this GitHub binding names no repository (owner ${c.owner ?? 'none'}, repo ${c.repo ?? 'none'}), and a git credential is minted for one repository only, never installation-wide — pick the repository on the project's Integrations page`,
      );
    }
    // narrowed to the binding's one repository: the installation may reach others, and a box holds
    // this token while git runs (ISS-765)
    const { token, expiresAt } = await mintInstallationToken(
      {
        appId: s.appId,
        privateKey: s.privateKey,
        installationId: c.installationId,
        ...(c.apiBaseUrl ? { apiBaseUrl: c.apiBaseUrl } : {}),
      },
      [c.repo],
      // git reads and writes contents and nothing else: checks and change requests are read through
      // Forge's source routes, so a box never holds a token that reaches those APIs (ISS-708 c2)
      GIT_PERMISSIONS,
    );
    return {
      username: 'x-access-token',
      password: token,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  },
};
