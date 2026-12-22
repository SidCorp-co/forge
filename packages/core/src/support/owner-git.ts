// A git credential for an owner-mode channel agent was minted here (ISS-765). Owner mode belonged to the
// retired channel agent (ISS-2027): no session is placed in it, so the door refuses by name and mints nothing.

import { sessionCaller } from './access.js';
import type { SupportCaller } from './acts.js';
import { no, type Outcome } from './outcome.js';

export interface OwnerGitAsk {
  host: string;
  path: string;
}

export interface OwnerGitGrant {
  username: string;
  password: string;
  expiresAt: string;
}

export async function ownerGitCredential(
  caller: SupportCaller,
  _ask: OwnerGitAsk,
): Promise<Outcome<OwnerGitGrant>> {
  await sessionCaller(caller, { anyRoom: true });
  return no(
    'SUPPORT_GIT_NOT_OWNER_MODE',
    '/host',
    "no git credential is minted for a session: owner mode was the retired channel agent's, and this session works in the checkout view its grant shows, pushing nothing itself",
  );
}
