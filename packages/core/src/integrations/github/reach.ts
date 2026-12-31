// Where one GitHub App connection already reaches an account, read from recorded installations and bindings.

import { listInstallationsForOrgs } from './installations.js';

export async function githubReach(args: {
  connectionId: string;
  orgId: string;
  namespace: string;
  repository: string;
  bound: readonly Record<string, unknown>[];
}): Promise<string | null> {
  const account = args.namespace.toLowerCase();
  const full = `${account}/${args.repository.toLowerCase()}`;
  const recorded = await listInstallationsForOrgs(args.connectionId, [args.orgId]);
  const held = recorded.filter((r) => r.accountLogin.toLowerCase() === account);
  const live = held.find(
    (r) => r.state === 'active' && !r.removedRepositories.some((n) => n.toLowerCase() === full),
  );
  if (live) return `installation ${live.installationId} on ${live.accountLogin}`;
  if (held.length > 0) return null;
  const used = args.bound.find(
    (c) => typeof c.owner === 'string' && c.owner.toLowerCase() === account,
  );
  return used ? `another binding of it already reaches ${args.namespace}` : null;
}
