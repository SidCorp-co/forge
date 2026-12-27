// A release is accepted before its merges, so a grant the merge needs is named at the accept (ISS-2093 c4).

import { checkInstallationGrant } from './installation-permissions.js';

export async function githubMergeGrantGap(
  args: Parameters<typeof checkInstallationGrant>[0],
): Promise<string | null> {
  const grant = await checkInstallationGrant(args);
  if (grant.kind === 'granted') return null;
  if (grant.kind === 'unread') {
    return `Whether the GitHub App on ${args.repository} holds \`administration: read\` could not be read (${grant.reason}), and a merge without it is refused \`protection-unreadable\`.`;
  }
  if (!grant.shortfall.some((s) => s.permission === 'administration')) return null;
  return `The GitHub App on ${args.repository} lacks \`administration: read\`, so its branch protection cannot be read and a merge is refused \`protection-unreadable\`. ${grant.message}`;
}
