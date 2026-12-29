import { randomBytes } from 'node:crypto';

const PAT_ENVS = ['dev', 'stg', 'prd'] as const;
type PatEnv = (typeof PAT_ENVS)[number];

/** Anchored — full match for token validation. */
const PAT_PATTERN = /^forge_pat_(dev|stg|prd)_[A-Fa-f0-9]{64}$/;

/** Loose prefix detector — used by the auth dispatcher to choose the PAT path. */
const PAT_PREFIX_PATTERN = /^forge_pat_(dev|stg|prd)_/;

export const PAT_PREFIX_LEN = 18;
const PAT_BODY_BYTES = 32;

export function patEnvForNodeEnv(nodeEnv: string): PatEnv {
  if (nodeEnv === 'production') return 'prd';
  if (nodeEnv === 'staging') return 'stg';
  return 'dev';
}

export function generatePatPlaintext(tag: PatEnv): string {
  const body = randomBytes(PAT_BODY_BYTES).toString('hex');
  return `forge_pat_${tag}_${body}`;
}

export function isPatLike(token: string): boolean {
  return PAT_PREFIX_PATTERN.test(token);
}

export function isPatValid(token: string): boolean {
  return PAT_PATTERN.test(token);
}

export function patPrefixOf(token: string): string {
  return token.slice(0, PAT_PREFIX_LEN);
}

const DEVICE_TOKEN_NAME_PREFIX = 'device:';

export const deviceTokenNameFor = (deviceId: string) => `${DEVICE_TOKEN_NAME_PREFIX}${deviceId}`;

/** Whether a token of this name on this box is the box's own credential (`device:<id>`), not a checkout's. */
export const isDeviceTokenOf = (name: string, deviceId: string | null): boolean =>
  deviceId !== null && name === deviceTokenNameFor(deviceId);

/**
 * The name of the credential an org admin gives an agent account (`orgs/agent-accounts.ts`), fenced
 * to the agent's memberships like its box's; a name taken may carry a suffix after it.
 */
export const AGENT_TOKEN_NAME_PREFIX = 'agent:';

export const agentTokenNameFor = (handle: string) => `${AGENT_TOKEN_NAME_PREFIX}${handle}`;

export const WORKSPACE_TOKEN_NAME_PREFIX = 'workspace:';

/**
 * The credential a box writes into one provisioned checkout's `.mcp.json`, so
 * a person opening `claude` there reaches this project. Distinct from the
 * device credential (`device:<id>`): that one names the machine and is fenced
 * to nothing for a human holder, which is why it cannot serve this.
 */
export const workspaceTokenNameFor = (deviceId: string, projectId: string) =>
  `${WORKSPACE_TOKEN_NAME_PREFIX}${deviceId}:${projectId}`;

/**
 * The prefix of the retired checkout tokens of one checkout: an earlier credential kept valid for a
 * session that still holds it across a re-mint (ISS-1584), each named by this prefix and an id.
 */
export const retiredWorkspaceTokenPrefixFor = (deviceId: string, projectId: string) =>
  `${workspaceTokenNameFor(deviceId, projectId)} retired `;

const TURN_TOKEN_NAME_PREFIX = 'turn:';

/**
 * The token a session on a paired box answers one person's message under
 * (`agent-sessions/session-credential.ts`), found by this name to be revoked when the session ends.
 */
export const turnTokenNameFor = (sessionId: string) => `${TURN_TOKEN_NAME_PREFIX}${sessionId}`;

const TURN_DEFAULT_NAME_PREFIX = 'turn ';

export const turnTokenDefaultName = (at: Date, nonce: string) =>
  `${TURN_DEFAULT_NAME_PREFIX}${at.toISOString()} ${nonce}`;

const AGREEMENT_NAME_PREFIX = 'chat agreement ';

/**
 * The token one agreed chat proposal is written under, as the person who agreed
 * (`assistant/agreement/execute.ts`): minted for that proposal alone and revoked once it is written.
 */
export const agreementTokenNameFor = (proposalId: string) =>
  `${AGREEMENT_NAME_PREFIX}${proposalId}`;

const SCRIPT_READ_NAME_PREFIX = 'script read ';

/**
 * The token one sandbox run reads Forge under, as its owner (`sandbox/forge-read.ts`): read-only,
 * fenced to the run's project, minted on the run's first read and revoked when the run ends.
 */
export const scriptReadTokenName = (at: Date, nonce: string) =>
  `${SCRIPT_READ_NAME_PREFIX}${at.toISOString()} ${nonce}`;

const STEWARD_NAME_PREFIX = 'steward ';

/**
 * The token one steward act is made under, as the project's steward account
 * (`steward/credential.ts`): fenced to the project, narrowed to the steward's menu, and revoked once
 * the act ends. It is not a chat door: the steward's writes are its own, never held for a person.
 */
export const stewardTokenName = (at: Date, nonce: string) =>
  `${STEWARD_NAME_PREFIX}${at.toISOString()} ${nonce}`;

export const isTurnTokenName = (name: string) =>
  name.startsWith(TURN_TOKEN_NAME_PREFIX) ||
  name.startsWith(TURN_DEFAULT_NAME_PREFIX) ||
  name.startsWith(AGREEMENT_NAME_PREFIX);

export type TurnTokenOrigin =
  | { door: 'assistant-turn' }
  | { door: 'box-session'; sessionId: string }
  | { door: 'agreement'; proposalId: string };

/**
 * Which chat door minted a turn token: an in-process assistant turn (`turn <at> <nonce>`), a
 * session on a paired box (`turn:<sessionId>`), the write of one agreed proposal
 * (`chat agreement <proposalId>`), or none for any other token.
 */
export function turnTokenOrigin(name: string): TurnTokenOrigin | null {
  if (name.startsWith(AGREEMENT_NAME_PREFIX)) {
    return { door: 'agreement', proposalId: name.slice(AGREEMENT_NAME_PREFIX.length) };
  }
  if (name.startsWith(TURN_DEFAULT_NAME_PREFIX)) return { door: 'assistant-turn' };
  if (name.startsWith(TURN_TOKEN_NAME_PREFIX)) {
    return { door: 'box-session', sessionId: name.slice(TURN_TOKEN_NAME_PREFIX.length) };
  }
  return null;
}

const MCP_OAUTH_NAME_PREFIX = 'mcp oauth ';

/**
 * The access token an MCP client holds for one consent (`credentials/mcp-oauth-store.ts`): an
 * hour long, superseded at every refresh, and revoked on the tokens page to end the grant.
 */
export const mcpOauthTokenNameFor = (grantId: string) => `${MCP_OAUTH_NAME_PREFIX}${grantId}`;

/** The consent an MCP client's access token was minted for, by the token's name; null for any other token. */
export const mcpOauthGrantIdOf = (name: string): string | null =>
  name.startsWith(MCP_OAUTH_NAME_PREFIX) ? name.slice(MCP_OAUTH_NAME_PREFIX.length) : null;

const CORE_NAME_PREFIXES = [
  DEVICE_TOKEN_NAME_PREFIX,
  WORKSPACE_TOKEN_NAME_PREFIX,
  TURN_TOKEN_NAME_PREFIX,
  TURN_DEFAULT_NAME_PREFIX,
  AGREEMENT_NAME_PREFIX,
  SCRIPT_READ_NAME_PREFIX,
  STEWARD_NAME_PREFIX,
  MCP_OAUTH_NAME_PREFIX,
];

/**
 * Who holds a token core mints, by its name's prefix: the agent kind a door's use is counted under
 * (ISS-1251). A `turn:` token is a box session's, read further by its session; a token whose name
 * has none of these is its holder's own.
 */
export const TOKEN_HOLDER_PREFIXES: readonly (readonly [prefix: string, holder: string])[] = [
  [TURN_TOKEN_NAME_PREFIX, 'session'],
  [TURN_DEFAULT_NAME_PREFIX, 'assistant'],
  [AGREEMENT_NAME_PREFIX, 'assistant'],
  [DEVICE_TOKEN_NAME_PREFIX, 'box'],
  [WORKSPACE_TOKEN_NAME_PREFIX, 'checkout'],
  [SCRIPT_READ_NAME_PREFIX, 'sandbox'],
  [STEWARD_NAME_PREFIX, 'steward'],
  [MCP_OAUTH_NAME_PREFIX, 'mcp-client'],
];

/** The prefix a box session's turn token is named with, before its session id. */
export const SESSION_TURN_TOKEN_PREFIX = TURN_TOKEN_NAME_PREFIX;

// a person's token named like a turn token would make their CLI writes read as written through the assistant
export const coreTokenNamePrefixOf = (name: string): string | null =>
  CORE_NAME_PREFIXES.find((p) => name.startsWith(p)) ?? null;
