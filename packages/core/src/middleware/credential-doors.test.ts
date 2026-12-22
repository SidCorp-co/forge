// Every door a credential is presented at, and what a chat credential meets there (REQ-30 BC-4,
// ISS-439). A chat credential is a token core minted for a chat — an Agent session's turn token, the
// Assistant's turn token, an agreed proposal's token — and every one is a PAT, so it is never a
// session JWT, and the one chat write rule has to run wherever a PAT is admitted. The integration
// suite (`tests/integration/chat-agreement-default-e2e.test.ts`) presents a real turn token at each
// door.
//
// Default-deny, read by type (round 7). Rounds 5 and 6 recognised a door by the forms they had been
// shown (verifier names, then request-read syntax), and each reviewer found a form outside the list.
// Here credential-access.fixture.ts type-checks core's src and visits every expression whose static
// type is a request carrier, whatever it is named: each use is a member credential-inputs.fixture.ts
// classifies, a typed flow read as a slice, or a refusal naming what cannot be read. Every input
// read by name, every whole read and every hono-family import is classified there as a credential
// or not; anything unclassified is red, naming its module. A credential access seeds the binding
// walk of rounds 5 and 6 (credential-walk.fixture.ts), beside the primitives a secret is checked
// with, and every module the walk reaches is named below in exactly one list.
//
// What the walk does not read, exactly:
//   - a value whose static type is no carrier and that no typed flow reached from one: what a
//     package parses out of a carrier handed to it (the MCP transport's tool arguments, ws frames
//     after handleUpgrade) is one classified whole read at the hand-off, not field by field;
//   - what a module does with a value after reading it: an input classified plain and compared by
//     hand with a secret is misclassified, and the classification is the claim a reviewer checks;
//   - a module handed a credential string by a door and checking it by hand, through no seed: the
//     door that read it is named, the checker is not;
//   - a field nested inside a validated object: it is classified under its top-level field;
//   - bytes on an upgraded socket after the handshake (a Duplex is not a carrier);
//   - code outside core's src, and test and fixture files.
//
// The scan reads src by path, not by import, so the doors it guards declare it (ISS-530: a renamed
// read in github-connect-routes.ts reached dev unselected and went red only in the whole suite).
// The walk reads every route in core's tree, so any file there can add an input it must classify.
// @direct-test-of packages/core/src/
//
// What in a file can change this test's answer, so `pnpm test:changed` runs it only for a touched
// file that has one (ISS-769; the merge check runs it for every file under src). A carrier is
// named by its type or reached through a member only a carrier has; a check primitive is imported;
// a binding that mints, digests or verifies a secret is imported or re-exported, which is how the
// walk reaches a module holding no carrier (orgs/service.ts through invitationDigest). Whatever the
// walk reaches by a name none of these spell is caught by the merge check, which reads no line here.
// @direct-test-when ['"](?:hono|hono/[^'"]*|@hono/[^'"]*|jose|argon2|(?:node:)?crypto|ws|undici)['"]
// @direct-test-when \b(?:Context|HonoRequest|Request|Headers|URL|URLSearchParams|IncomingMessage|IncomingHttpHeaders|WebSocket|fetch)\b
// @direct-test-when \.(?:req|raw|headers|searchParams|href|search|hash|username|password|rawHeaders)\b
// @direct-test-when \b(?:timingSafeEqual|digestToken|hashShareToken)\b
// @direct-test-when ^(?:import|export)\s(?!type\b)[^;]*\b\w*(?:Token|token|Digest|digest|Hash|hash|Verify|verify|Pat(?![a-z])|Credential|credential|Secret|secret)\w*\b[^;]*\bfrom\b

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scanAccesses } from './credential-access.fixture.js';
import type { Access } from './credential-ast.fixture.js';
import {
  CREDENTIAL_INPUTS,
  CREDENTIAL_READS,
  FRAMEWORK_IMPORTS,
  PLAIN_INPUTS,
  PLAIN_READS,
  SURFACE,
} from './credential-inputs.fixture.js';
import { readDoors } from './credential-walk.fixture.js';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');

/** What a presented secret is checked with, by the package exporting it. */
const PRIMITIVES: Readonly<Record<string, readonly string[]>> = {
  argon2: ['verify'],
  jose: ['jwtVerify', 'jwtDecrypt', 'compactVerify', 'flattenedVerify', 'generalVerify'],
  'hono/jwt': ['verify'],
  'node:crypto': ['timingSafeEqual', 'verify', 'createVerify'],
  crypto: ['timingSafeEqual', 'verify', 'createVerify'],
};

/** Core's own digests a presented secret is looked up by. */
const CORE_SEEDS: Readonly<Record<string, readonly string[]>> = {
  'lib/token-digest.ts': ['digestToken'],
  'shares/token.ts': ['hashShareToken'],
};

/** Each module a chat credential can be presented at, and what it meets there. */
const DOORS: Readonly<Record<string, string>> = {
  'credentials/pat.ts': 'defines verifyPat, the one PAT verification every door below calls',
  'credentials/jwt.ts':
    'defines verifyUserToken: a session JWT, which no chat credential is (every one is a PAT)',
  'credentials/device-credential.ts':
    'readBoxToken reads a token core handed a chat as handed, never as the box it is fenced to',
  'middleware/pat-rest-surface.ts':
    'beginPatRequest, called only by auth.ts:admitPat, which runs admitChatWrite on every write',
  'middleware/auth.ts':
    'requireAuth and requireUserOrDevice admit a chat credential through admitPat, so the chat write rule runs',
  'middleware/require-device.ts':
    'requireDevice refuses a chat credential TURN_CREDENTIAL_NOT_A_BOX',
  'middleware/require-pat.ts':
    'requirePat admits /mcp, where mcp/server.ts asks rest-hold.ts:refuseChatToolWrite before a tool runs',
  'project-config/acting-secret-routes.ts':
    'a box credential reads one secret the project declares for acting, as its master or a run it declared: GET only, decided by the declaration',
  'project-config/routes.ts':
    'callingDevice is a read on a route requireAuth admits; a chat credential names no device there',
  'project-config/testing-secrets-routes.ts':
    'a job credential reads one job’s testing secrets: GET only, decided by the job it names',
  'project-config/variables-routes.ts':
    'a job credential reads one run’s environment variables: GET only, decided by the run it names',
  'ws/server.ts': 'resolveBearer opens the socket for a person or a box, never a chat credential',
  'auth/password.ts': 'defines verifyPassword: a password hash, which no chat credential is',
  'auth/read.ts':
    'projectInvitationStanding digests an invitation token and matches its hash; a chat credential is a PAT, never one',
  'auth/login.ts':
    'session sign-in takes an email and a password and refuses an agent; a chat credential is neither',
  'auth/reauth.ts':
    'a password recheck behind requireAuth, where the chat write rule runs first; a chat credential carries no password',
  'credentials/refresh-token.ts':
    'defines verifyRefreshToken: a refresh token hash, which a PAT never matches',
  'auth/service.ts':
    'rotateRefreshToken matches a refresh token under its prefix; a chat credential is a PAT, never one',
  'auth/refresh.ts':
    'reads the refresh cookie and refuses an agent; a chat credential is never a refresh token',
  'auth/oauth/state.ts':
    'defines verifyState: the OAuth state cookie, a JWT under its own issuer that admits no caller',
  'auth/oauth/handler.ts':
    'handleCallback signs a person in from the provider’s answer and its state cookie, never a presented token',
  'previews/ticket.ts':
    'a preview ticket and viewer cookie are JWTs under their own issuers; a PAT verifies as neither',
  'boxes/viewer.ts':
    'a box ticket is a JWT under its own issuer naming one box and channel, minted behind requireAuth and spent once; a PAT verifies as none',
  'previews/relay.ts':
    'the preview host admits a viewer by its cookie or a ticket it spends, never a bearer token',
  'middleware/route-refs.ts':
    'verifyPat reads a fenced token only to refuse a reference outside its fence PAT_PROJECT_OUTSIDE_FENCE, after requireUserOrDevice admitted the caller; it admits nobody (ISS-723 c2)',
  'middleware/bearer.ts':
    'reads the Authorization header and session cookies and admits nothing; each caller is named here',
  'credentials/cookie.ts':
    'requestCookieValues reads forge_auth cookies, which carry only sessions core wrote, never a PAT',
  'auth/register.ts':
    'sign-up takes an email and a new password and stores its hash; a chat credential is neither',
  'auth/oauth/routes.ts':
    'the OAuth callback hands the provider’s code and state to handleCallback; a PAT is neither',
  'web-host/demo-credential.ts':
    'a request presenting any credential passes untouched to the doors above; only a credentialless one on a demo core gets the demo member’s session',
};

/**
 * Each module another secret is presented at, looked up its own way, and why a PAT never matches.
 * Each is a door R2 found unnamed, or one the default-deny scan found beside them.
 */
const SECRET_DOORS: Readonly<Record<string, string>> = {
  'lib/hmac.ts':
    'checks a provider’s body signature or shared webhook token; a chat credential is neither',
  'integration-door/webhook-inbound-routes.ts':
    'a webhook verified against its binding’s secret, or the instance App’s; a chat credential in that header verifies as nothing',
  'integrations/github/connect.ts':
    'readConnectState checks an HMAC-signed connect state, which a PAT never is',
  'integration-door/github-connect-routes.ts':
    'the GitHub callbacks check their connect state behind requireAuthOrLand, which admits through requireAuth, where the chat write rule runs',
  'integrations/identity/github.ts':
    'exchanges GitHub’s code at its token endpoint; a PAT is no OAuth code',
  'integrations/identity/oidc.ts':
    'exchanges the provider’s code at its token endpoint; a PAT is no OAuth code',
  'integrations/support-api/owner-oauth.ts':
    'trades a product’s code at its token endpoint for the owner’s tokens (ISS-1047); a PAT is no OAuth code',
  'support/owner-sign-in.ts':
    'finishOwnerSignIn looks a sign-in up by the SHA-256 of the state the product returns, spends it once, and trades its code with the PKCE verifier only core holds; a PAT is neither',
  'support/secret-write.ts':
    'PUT /api/secret-writes/:token sets one secret slot with no session, for whoever holds the write token core minted for one ask; it is looked up by its SHA-256, spent once, and a PAT is never one',
  'support/owner-routes.ts':
    'GET /api/support/owner-sign-in/callback takes a product’s code and a state core minted for one owner sign-in, with no session; the state is looked up by its SHA-256 and spent once, and a PAT is neither',
  'devices/login-routes.ts':
    'GET /login/poll answers a box credential, with no session, to whoever holds a pairing code core minted for that login and looks up by digest; a PAT is never one. Approving a code sits behind requireAuth, where the chat write rule runs',
  'lib/token-digest.ts':
    'defines digestToken, the SHA-256 a pairing code, an invitation or a verification token is looked up by',
  'lib/invitation.ts': 'invitationDigest digests an invitation token for its lookup',
  'orgs/invitations-routes.ts':
    'GET /:token reads an org invitation by its token, with no session; accepting sits behind requireAuth',
  'projects/invitations-routes.ts':
    'GET /:token reads a project invitation by its token, with no session; accepting sits behind requireAuth',
  'orgs/read.ts': 'orgInvitationByToken looks an org invitation up by its token’s digest',
  'projects/read.ts':
    'projectInvitationByToken looks a project invitation up by its token’s digest',
  'orgs/invitations.ts':
    'issues an org invitation token, storing its digest, and consumes it by that digest',
  'projects/invitation-token.ts':
    'issues a project invitation token, storing its digest, and consumes it by that digest',
  'orgs/service.ts': 'declineOrgInvitation finds the invitation by its token’s digest',
  'projects/service.ts': 'declineProjectInvitation finds the invitation by its token’s digest',
  'auth/verify.ts':
    'GET /verify consumes an email verification token from the query, with no session',
  'auth/verification-token.ts':
    'issues a verification token, storing its digest, and consumes it by that digest',
  'shares/routes.ts':
    'POST /open opens one share for whoever holds its token, with no session; a PAT is never a share token',
  'shares/service.ts': 'openShare looks a share up by its token’s SHA-256',
  'shares/token.ts': 'defines hashShareToken, the SHA-256 a share token is looked up by',
  'widget/routes.ts':
    'the feedback widget’s public door: a visitor session token in Authorization and a status link token in the path, each looked up by its SHA-256, and a site key naming a binding; a PAT is none of them',
  'widget/sessions.ts':
    'sessionOf looks a visitor session up by its token’s SHA-256; openSession checks a signed visitor identity',
  'widget/status.ts': 'statusOfLink looks a status link up by its token’s SHA-256',
  'widget/tokens.ts':
    'mints the widget’s session and status tokens and digests them for their lookup',
  'widget/rules.ts':
    'signatureRefusal checks a client backend’s HMAC over a visitor’s id against the binding’s signing secret, in constant time',
  'integration-door/mcp-relay-routes.ts':
    'the storefront MCP relay admits only the relay ticket core minted for one binding, read by readRelayTicket; a PAT verifies as none',
  'integrations/mcp-relay.ts':
    'readRelayTicket verifies a relay ticket, a JWT under its own issuer naming one binding; a PAT is never one',
  'integration-door/git-relay-routes.ts':
    'git’s smart HTTP at /api/git admits only the relay ticket core minted for one device and binding, read by readGitRelayTicket; a PAT verifies as none',
  'integrations/source-host/git-relay.ts':
    'readGitRelayTicket verifies a git relay ticket, a JWT under its own issuer naming one device and binding; a PAT is never one',
  'uploads/routes.ts':
    'an upload or download ticket, a uuid core minted for one file, is the only authority there; a PAT is never one',
  'credentials/mcp-oauth-routes.ts':
    'POST /token redeems a code or a refresh token core minted for an MCP client, with no session; a PAT is neither. Consent sits behind requireAuth, where the chat write rule runs, and refuses a token by PAT_UNGRANTABLE',
  'credentials/mcp-oauth-store.ts':
    'redeemCode and refreshGrant look a code or a refresh token up by its digest; a PAT digests to neither',
  'feedback/server-key-door.ts':
    'a product server’s feedback key, read by readServerKeyBearer and looked up by its SHA-256, files POST …/feedback on its one project as the product’s account, reads GET …/feedback/:fb of an item that account filed, and sets no session; a PAT is never one, and passes on to requireAuth',
  'feedback/server-keys.ts':
    'serverKeyOf looks a feedback server key up by its SHA-256; mintServerKey stores only the digest of what it mints',
  'feedback/server-key-rules.ts':
    'mints a feedback server key and digests it for its lookup; a PAT never matches its shape',
  'servers/signature.ts':
    'signatureMatches compares a command signature core made with its own HMAC key; it is no PAT and sets no session',
  'servers/access.ts':
    'reportAccess refuses a result whose signature is not the one claimAccess returned for that grant, and a result that looks like a credential; a PAT never matches and core holds no credential',
  'servers/commands.ts':
    'reportCommand refuses a result whose signature is not the one claimCommand returned for that command; a PAT never matches',
  'servers/routes.ts':
    'the servers doors: each sits behind requireAuth and a declared permission; the report door carries a command signature core made, which is no PAT',
  'servers/session-routes.ts':
    'the session and session-line doors: each sits behind requireAuth and servers.command or servers.read; the line report carries a signature core made at the claim, which is no PAT',
  'servers/session-lines.ts':
    'reportLine refuses a result whose signature is not the one claimLine returned for that line; a PAT never matches',
  'monitoring/routes.ts':
    'the monitoring doors (ISS-1225): the sd or alerts token Forge minted for the connection the path names, and a project’s agent token, each looked up by its SHA-256; each sets no session, and a PAT is none of them',
  'monitoring/connections.ts':
    'connectionAdmitting admits a presented token only where it is the named connection’s token of the door’s kind, by its SHA-256; a PAT never matches',
  'integrations/prometheus/store.ts':
    'connectionAdmits looks a monitoring connection’s sd or alerts token up by its SHA-256; mintConnectionToken stores only the digest of what it mints',
  'monitoring/agent-tokens.ts':
    'projectOfAgentToken looks a project’s monitoring agent token up by its SHA-256; mintAgentToken stores only the digest of what it mints',
  'credentials/mcp-oauth-shape.ts':
    'pkceAnswers checks a PKCE verifier against the challenge its code was issued with, in constant time; mintSecret digests what it mints',
};

/** Each module the walk reaches that admits nobody, and why. */
const ADMITS_NOTHING: Readonly<Record<string, string>> = {
  'orgs/routes.ts': 'issues an org invitation token behind requireAuth; it checks none',
  'projects/members-routes.ts':
    'issues a project invitation token behind requireAuth; it checks none',
  'shares/forge-link.ts': 'publishes a share, minting its token; it checks none',
  'widget/drafts.ts': 'confirming a visitor’s draft mints its status link token; it checks none',
  'root-routes.ts': 'GET /pair passes a pairing code on to the web app’s pair page unread',
  'web-host/host.ts':
    'the /admin page gate hands every forge_auth value to core’s own /api/admin/whoami, where requireAuth decides',
  'web-host/mount.ts':
    'puts the web host and the demo credential in front of the router; checks none',
  'feedback/server-key-routes.ts':
    'mints, lists and revokes feedback server keys behind requireAuth and project.admin; it checks none',
  'monitoring/project-routes.ts':
    'mints a project’s monitoring agent token behind requireAuth and project.admin, and reads its metrics behind project.read; it checks no credential',
  'monitoring/connection-admin.ts':
    'mints a monitoring connection’s sd or alerts token for a connection its door loaded; it checks none',
  'integration-door/connection-routes.ts':
    'mints a monitoring connection’s tokens behind requireAuth and the connection’s manage rule; it checks none',
  'route-registry.ts': 'mounts the web host ahead of every route; checks none',
  'index.ts': 'serves app.fetch, which a demo core wraps in the demo credential; checks none',
};

/**
 * Exported bindings that admit through a verifier and are mounted as middleware: the routes they
 * guard sit behind the door that exports them, so the walk stops here.
 */
const GATES: Readonly<Record<string, readonly string[]>> = {
  'middleware/auth.ts': ['requireAuth', 'requireUserOrDevice'],
  'middleware/require-device.ts': ['requireDevice'],
  'middleware/require-pat.ts': ['requirePat'],
  'auth/oauth/handler.ts': ['handleCallback'],
  'previews/relay.ts': ['withPreviewHosts', 'relayPreviewRequest', 'relayPreviewUpgrade'],
  'ws/server.ts': ['attachWs'],
};

/** What each refusal below asks for, so a failure names the table to edit and how to choose. */
const FIXTURE = 'credential-inputs.fixture.ts';
const CLASSIFY_INPUT = `an input no table classifies: add its <kind>:<name> to CREDENTIAL_INPUTS in ${FIXTURE} if a presented secret arrives in it, else to the PLAIN_INPUTS group that says why`;
const CLASSIFY_READ = `a whole read no table classifies: add its key to CREDENTIAL_READS in ${FIXTURE} if a presented secret arrives in it, else to the PLAIN_READS group that says why`;
const CLASSIFY_IMPORT = `a hono-family import no table classifies: add it to FRAMEWORK_IMPORTS in ${FIXTURE}, saying whether it reads a credential`;
const STALE = `classified, but nothing in src reads it any more: delete it from ${FIXTURE} or the list here`;
const TWICE = `classified twice: keep it in one table of ${FIXTURE}`;

const plainInputs = new Set(Object.values(PLAIN_INPUTS).flat());
const plainReads = new Set(Object.values(PLAIN_READS).flat());
const isSeed = (a: Access) =>
  a.kind === 'input' ? a.key in CREDENTIAL_INPUTS : a.kind === 'whole' && a.key in CREDENTIAL_READS;
const frameworkSeeds: Record<string, string[]> = {};
for (const [key, entry] of Object.entries(FRAMEWORK_IMPORTS)) {
  const [spec = '', name = ''] = key.split(/:(?=[^:]*$)/);
  if (entry.credential) frameworkSeeds[spec] = [...(frameworkSeeds[spec] ?? []), name];
}

const scan = scanAccesses(SRC, SURFACE);
const all = [...scan.accesses].flatMap(([mod, list]) => list.map((a) => ({ mod, ...a })));
const read = readDoors({
  files: scan.files,
  accesses: scan.accesses,
  isSeed,
  primitives: { ...PRIMITIVES, ...frameworkSeeds },
  coreSeeds: CORE_SEEDS,
  gates: GATES,
});

describe('every door a credential is admitted at is named, with what a chat credential meets there', () => {
  it('reads every request access by type, and refuses none', () => {
    expect(all.filter((a) => a.kind === 'refused').map((a) => a.key)).toEqual([]);
  });

  // The inputs are read from every route in src, so a new route needs no edit here unless it reads
  // an input nobody classified yet; then it fails naming the input and where it goes (ISS-1254).
  it('classifies every input read by name, naming the module that reads it', () => {
    const unclassified = all
      .filter((a) => a.kind === 'input' && !(a.key in CREDENTIAL_INPUTS) && !plainInputs.has(a.key))
      .map((a) => `${a.mod} reads ${a.key}`);
    expect([...new Set(unclassified)].sort(), CLASSIFY_INPUT).toEqual([]);
  });

  it('classifies every whole read', () => {
    const unclassified = all
      .filter((a) => a.kind === 'whole' && !(a.key in CREDENTIAL_READS) && !plainReads.has(a.key))
      .map((a) => a.key);
    expect([...new Set(unclassified)].sort(), CLASSIFY_READ).toEqual([]);
  });

  it('classifies each input and read once, and none that core does not make', () => {
    const seen = new Set(all.map((a) => a.key));
    const listed = [
      ...Object.keys(CREDENTIAL_INPUTS),
      ...plainInputs,
      ...Object.keys(CREDENTIAL_READS),
      ...plainReads,
    ];
    expect(
      listed.filter((k) => !seen.has(k)),
      STALE,
    ).toEqual([]);
    expect(
      listed.filter((k, i) => listed.indexOf(k) !== i),
      TWICE,
    ).toEqual([]);
  });

  it('lists every hono, hono/* and @hono/* import as reading a credential or not', () => {
    const imports = [...scan.frameworkImports].flatMap(([mod, list]) =>
      list.map((i) => ({ mod, key: i.key })),
    );
    const unlisted = imports.filter((i) => !(i.key in FRAMEWORK_IMPORTS));
    expect(unlisted.map((i) => `${i.mod} imports ${i.key}`).sort(), CLASSIFY_IMPORT).toEqual([]);
    const used = new Set(imports.map((i) => i.key));
    expect(
      Object.keys(FRAMEWORK_IMPORTS).filter((k) => !used.has(k)),
      STALE,
    ).toEqual([]);
  });

  it('names every module a credential reaches in exactly one list', () => {
    const lists = [DOORS, SECRET_DOORS, ADMITS_NOTHING].flatMap((l) => Object.keys(l));
    expect(
      read.doors.filter((d) => !lists.includes(d)),
      'a module a credential reaches that no list names: add it, with what a chat credential meets there, to DOORS, SECRET_DOORS or ADMITS_NOTHING in credential-doors.test.ts',
    ).toEqual([]);
    expect(
      lists.filter((d) => !read.doors.includes(d)),
      STALE,
    ).toEqual([]);
    expect(lists.filter((k, i) => lists.indexOf(k) !== i)).toEqual([]);
  });

  it('hands no check primitive to another module as a value, where no walk can follow it', () => {
    expect([...read.handoffs.values()].flat().sort()).toEqual([]);
  });

  it('names each gate as a binding its door exports that reaches a verifier', () => {
    for (const [door, gates] of Object.entries(GATES)) {
      for (const gate of gates) expect(read.reaching.get(door), `${door}:${gate}`).toContain(gate);
    }
  });

  it('/mcp asks the chat write rule before a tool runs', () => {
    const mcp = readFileSync(join(SRC, 'mcp/server.ts'), 'utf8');
    expect(mcp).toMatch(/await chatToolWriteRefusal\(name, args,/);
  });

  it('the only PAT admission on the REST plane runs the chat write rule', () => {
    const auth = readFileSync(join(SRC, 'middleware/auth.ts'), 'utf8');
    const admitPat = auth.slice(auth.indexOf('async function admitPat('));
    expect(admitPat.slice(0, admitPat.indexOf('\n}\n'))).toContain('await admitChatWrite(c);');
    const surface = 'middleware/pat-rest-surface.ts';
    const binders = read.modules
      .filter((m) =>
        [...m.bindings.values()].some(
          (b) => b.from === surface && ('namespace' in b || b.name === 'beginPatRequest'),
        ),
      )
      .map((m) => m.key);
    expect(binders.sort()).toEqual(['middleware/auth.ts']);
  });
});
