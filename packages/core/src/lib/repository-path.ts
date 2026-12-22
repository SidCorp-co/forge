export const REPOSITORY_PATH_SHAPES =
  'owner/repo (GitHub) or namespace/repo with any number of subgroups, group/sub/repo (GitLab), with or without a trailing .git';

/** A repository's path on its host without slashes at the ends or `.git`, or null where it is not a namespace plus a repository. */
export function repositoryPathOf(raw: string): string | null {
  const path = raw
    .trim()
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');
  const segments = path.split('/');
  if (segments.length < 2) return null;
  return segments.every((s) => s !== '' && s !== '.' && s !== '..') ? path : null;
}
