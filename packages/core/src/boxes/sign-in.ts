// The sign-in door of a browser box (ISS-2024). A box opened on a project's running build lands on
// its sign-in page, and the session a judge holds (`forge-runner judge-login`) is a file on a
// checkout that agent-browser's `state load` does not apply. Pasting a cookie into an act would put
// a session into the act record. So core signs the box in: it reads the testing-profile actor's
// credential from the project's vault, spends it on the sign-in alone (`project-config/look-sign-in.ts`),
// and places the session in the box's browser as its own acts, each value shown as `SESSION_SHOWN`
// and no output kept (`acts.ts`). The caller names an environment and an actor, never a secret.

import type { BoxSignInAnswer, BoxSignInRequest } from '@forge/contracts/boxes';
import { BOX_RUNNING_STATES } from '@forge/contracts/boxes';
import { persistIssueAttachment } from '../issues/index.js';
import { RefusalError } from '../lib/refusal.js';
import {
  type BrowserCookie,
  type BrowserSession,
  environmentsOf,
  type LookSignIn,
  listTestingProfiles,
  lookSignIn,
  readProjectDocument,
  sitesOf,
} from '../project-config/index.js';
import { type BoxActor, refuse } from './access.js';
import { agentAct, SESSION_SHOWN } from './acts.js';
import { boxRecord } from './read.js';
import { ownedRow } from './service.js';
import { boxShot } from './shot.js';

/** One act of the session's placement: what the device runs, and what the feed shows of it. */
export interface SessionStep {
  run: string[];
  shown: string[];
}

/**
 * The cookies as the page that will read them holds them (ISS-2024). A sign-in is spent against the
 * environment's api service, so its `Set-Cookie` lines name that host, but the page a box opens is
 * the environment's web address, whose own `/api` route reaches the app: a cookie set for the api
 * host is never sent from there and the page reads no session. So each cookie is set for the page's
 * origin, and keeps its `Domain` only where that domain covers the page's host.
 */
export function cookiesForPage(cookies: BrowserCookie[], page: URL): BrowserCookie[] {
  return cookies.map((c) => {
    const covers =
      c.domain !== null && (page.hostname === c.domain || page.hostname.endsWith(`.${c.domain}`));
    return { ...c, url: page.origin, domain: covers ? c.domain : null };
  });
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export function placementFault(cookies: BrowserCookie[], page: URL): string | null {
  const plain = page.protocol === 'http:' && !LOOPBACK.has(page.hostname);
  for (const c of cookiesForPage(cookies, page)) {
    if ((c.secure || c.name.startsWith('__Secure-')) && plain) {
      return `cookie ${c.name} is Secure, and ${page.origin} is served over http, so the browser would drop it: its Secure flag cannot be placed there; open the environment at its https address`;
    }
    if (c.name.startsWith('__Host-') && (c.domain !== null || c.path !== '/')) {
      return `cookie ${c.name} is a __Host- cookie, which a browser takes only host-only at path /, and it names ${c.domain !== null ? `domain ${c.domain}` : `path ${c.path}`}`;
    }
  }
  return null;
}

/**
 * How each cookie was placed against the page that asked for it, by its domain, path and Secure
 * parts: what a refusal names when the box was given the session and the build still asked it to
 * sign in (ISS-2402 c3). Names and attributes only, never a value.
 */
export function placedParts(cookies: BrowserCookie[], page: URL): string {
  if (cookies.length === 0) return 'the sign-in set no cookie, so no cookie domain, path or Secure flag was placed';
  return cookies
    .map((c) => {
      const from = urlOf(c.url)?.hostname ?? null;
      const covers =
        c.domain !== null && (page.hostname === c.domain || page.hostname.endsWith(`.${c.domain}`));
      const domain =
        c.domain !== null && !covers
          ? `domain ${c.domain} does not cover ${page.hostname}, so it was set for ${page.hostname} alone and no call to ${c.domain} carries it`
          : c.domain === null && from !== null && from !== page.hostname
            ? `domain: ${from} set it host-only and it was placed for ${page.hostname}, so no call to ${from} carries it`
            : `domain ${c.domain ?? page.hostname}`;
      const under =
        c.path === '/' ||
        page.pathname === c.path ||
        page.pathname.startsWith(c.path.endsWith('/') ? c.path : `${c.path}/`);
      const path = under
        ? `path ${c.path}`
        : `path ${c.path}, which ${page.pathname} is not under, so only requests below ${c.path} carry it`;
      const secure = c.secure ? 'Secure' : 'not Secure';
      return `cookie ${c.name} (${domain}; ${path}; ${secure})`;
    })
    .join('; ');
}

/** The acts that put `session` in the box's browser, then open `url` signed in. */
export function sessionSteps(session: BrowserSession, url: string): SessionStep[] {
  const page = urlOf(url);
  const cookies = page ? cookiesForPage(session.cookies, page) : session.cookies;
  const steps: SessionStep[] = cookies.map((c) => {
    const flags = [
      '--url',
      c.url,
      ...(c.domain ? ['--domain', c.domain] : []),
      '--path',
      c.path,
      ...(c.httpOnly ? ['--http-only'] : []),
      ...(c.secure ? ['--secure'] : []),
      ...(c.sameSite ? ['--same-site', c.sameSite] : []),
    ];
    return {
      run: ['cookies', 'set', c.name, c.value, ...flags],
      shown: ['cookies', 'set', c.name, SESSION_SHOWN, ...flags],
    };
  });
  if (session.storage) {
    steps.push({ run: ['open', session.storage.origin], shown: ['open', session.storage.origin] });
    for (const [key, value] of session.storage.items) {
      steps.push({
        run: ['storage', 'local', 'set', key, value],
        shown: ['storage', 'local', 'set', key, SESSION_SHOWN],
      });
    }
  }
  steps.push({ run: ['open', url], shown: ['open', url] });
  return steps;
}

/** Place the session in the box; null once it is placed, else why not, naming the act, never a value. */
export async function placeSession(
  actor: BoxActor,
  boxId: string,
  session: BrowserSession,
  url: string,
  runId?: string,
): Promise<string | null> {
  for (const step of sessionSteps(session, url)) {
    const said = step.shown.slice(0, 2).join(' ');
    try {
      const done = await agentAct(actor, boxId, step.run, runId, step.shown);
      if (done.act.state !== 'done') {
        return `the box's \`${said}\` act ${done.act.state === 'pending' ? 'did not answer in time' : `ended ${done.act.state} (exit ${done.act.exitCode})`}`;
      }
    } catch (err) {
      if (!(err instanceof RefusalError)) throw err;
      return `the box refused its \`${said}\` act (${err.refusals.map((r) => r.code).join(', ')})`;
    }
  }
  return null;
}

export function urlOf(text: string | undefined): URL | null {
  if (!text) return null;
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** Each environment of the project with an address, by name, and every origin its sites serve. */
export async function environmentsWithAddress(
  projectId: string,
): Promise<{ named: Map<string, URL>; origins: Set<string> }> {
  const held = await readProjectDocument(projectId);
  const named = new Map<string, URL>();
  const origins = new Set<string>();
  for (const env of held ? environmentsOf(held.document) : []) {
    for (const site of sitesOf(env)) {
      const url = urlOf(site.url);
      if (!url) continue;
      origins.add(url.origin);
      if (site.name === env.name) named.set(env.name, url);
    }
  }
  return { named, origins };
}

/** What the project's environments hold, as a refusal says it: address, profile and actors, never a value. */
async function heldSaid(projectId: string): Promise<string> {
  const held = await readProjectDocument(projectId);
  const { named } = await environmentsWithAddress(projectId);
  const profiles = new Map(
    (await listTestingProfiles(projectId)).map((p) => [
      p.profileId,
      Object.keys(p.document.actors),
    ]),
  );
  const lines = (held ? environmentsOf(held.document) : []).map((env) => {
    const address = named.get(env.name) ? 'an address' : 'no address';
    const profile = env.declaration.testing;
    const actors = profile ? profiles.get(profile) : undefined;
    const says = !profile
      ? 'no testing profile'
      : actors
        ? `testing profile ${profile} (actors: ${actors.join(', ') || 'none'})`
        : `testing profile ${profile}, which the project does not hold`;
    return `${env.name}: ${address}, ${says}`;
  });
  return lines.length > 0 ? lines.join('; ') : 'no environment';
}

const LOGIN_PAGE = /^\/(log-?in|sign-?in|auth)(\/|$)/i;
/** What a build's own screen says where it took no session and stopped short of a redirect. */
const NOT_SIGNED_IN = /\bnot signed in\b|\bwithout a session\b/i;

const SETTLE_TRIES = 6;
const SETTLE_PAUSE_MS = 700;

/** The page a box stands on, read by `get url`; null where the box did not answer it. */
async function landedAt(actor: BoxActor, boxId: string, runId?: string): Promise<string | null> {
  const done = await agentAct(actor, boxId, ['get', 'url'], runId);
  return done.act.state === 'done' ? (done.act.stdout ?? '').trim() || null : null;
}

/** The page's own words, read by `get text body`; empty where the box did not answer. */
async function pageWords(actor: BoxActor, boxId: string, runId?: string): Promise<string> {
  const done = await agentAct(actor, boxId, ['get', 'text', 'body'], runId);
  return done.act.state === 'done' ? (done.act.stdout ?? '') : '';
}

/**
 * Where the box stands once the page has settled, and whether that is a signed-in page. An app
 * reads its session after it loads and only then redirects to its sign-in page or shows that it has
 * none, so `open`'s own url answers too early: wait for the network to idle, then read the page
 * until it stops moving, and judge that one (the first read of ISS-2024 said success on a page that
 * went to /login a moment later).
 */
export async function settledPage(
  actor: BoxActor,
  boxId: string,
  asked: URL,
  runId?: string,
): Promise<{ landed: string | null; signedIn: boolean; why: string | null }> {
  await agentAct(actor, boxId, ['wait', '--load', 'networkidle'], runId);
  let landed: string | null = null;
  for (let i = 0; i < SETTLE_TRIES; i++) {
    const now = await landedAt(actor, boxId, runId);
    const steady = i > 0 && now === landed;
    landed = now;
    const at = urlOf(landed ?? undefined);
    if (at && LOGIN_PAGE.test(at.pathname) && !LOGIN_PAGE.test(asked.pathname)) {
      return {
        landed,
        signedIn: false,
        why: `the build sent the box to ${at.pathname}: it does not take this session in a browser`,
      };
    }
    if (steady) break;
    await new Promise((resolve) => setTimeout(resolve, SETTLE_PAUSE_MS));
  }
  if (NOT_SIGNED_IN.test(await pageWords(actor, boxId, runId))) {
    return {
      landed,
      signedIn: false,
      why: 'the page settled on its own not-signed-in screen: the build read no session from the box',
    };
  }
  return { landed, signedIn: true, why: null };
}

export async function lostOnReopen(
  actor: BoxActor,
  boxId: string,
  asked: URL,
  runId?: string,
): Promise<string | null> {
  await agentAct(actor, boxId, ['open', asked.toString()], runId);
  const again = await settledPage(actor, boxId, asked, runId);
  return again.signedIn
    ? null
    : `reopening ${asked.pathname} without signing in again, ${again.why}`;
}

const FRESH_TRIES = 6;
const FRESH_PAUSE_MS = 500;

/**
 * The picture of the screen attached to the box's issue once the stream sends a frame that differs
 * from `before` (it can hold a frame older than the navigation); null with why where none can be kept.
 */
async function attachShot(
  row: { id: string; issueId: string | null; createdBy: string; openedAs: string },
  before: Buffer | null,
): Promise<{ shot: { attachmentId: string; name: string } | null; shotWhy: string | null }> {
  if (!row.issueId) {
    return {
      shot: null,
      shotWhy: 'the box was opened for no issue, so no picture is attached: take a screenshot act',
    };
  }
  let last: Awaited<ReturnType<typeof boxShot>> | null = null;
  for (let i = 0; i < FRESH_TRIES; i++) {
    last = await boxShot(row.id);
    if (last.ok && (!before || !last.bytes.equals(before))) break;
    await new Promise((resolve) => setTimeout(resolve, FRESH_PAUSE_MS));
  }
  if (!last?.ok) return { shot: null, shotWhy: last ? last.why : 'the box sent no frame' };
  // one per sign-in: an issue holds one attachment of a name, and a box signs in again
  const name = `box-${row.id.slice(0, 8)}-signin-${Date.now().toString(36)}.${last.mime === 'image/png' ? 'png' : 'jpg'}`;
  const file = await persistIssueAttachment({
    issueId: row.issueId,
    uploaderId: row.createdBy,
    uploaderAgency: row.openedAs === 'person' ? 'human' : 'agent',
    name,
    mime: last.mime,
    bytes: last.bytes,
  });
  return { shot: { attachmentId: file.id, name }, shotWhy: null };
}

export function modeSignInRefusal(mode: string): string | null {
  if (mode === 'browser') return null;
  return `a ${mode} box has no browser to place a session in, and no act fills an app's login, since the secret would stand on the record. The step that signs the app in is a person's: they take the box at its page, sign in and hand it back`;
}

/**
 * Sign a running browser box in to `req.environment` as `req.as` (else the profile's least
 * privileged actor) and open `req.path` there. Refused `BOX_SIGN_IN_NOT_HELD` naming what the
 * project's environments hold where the environment, its testing profile or the actor is not held,
 * and `BOX_SIGN_IN_FAILED` where the sign-in gave no session or the build still sent the box to its
 * sign-in page. The answer names the actor and the page, never a value.
 */
export async function signInBoxAs(
  actor: BoxActor,
  boxId: string,
  req: BoxSignInRequest,
  runId?: string,
): Promise<BoxSignInAnswer> {
  const row = await ownedRow(boxId, actor, 'sign a box in');
  const unsigned = modeSignInRefusal(row.mode);
  if (unsigned) throw refuse('BOX_MODE_UNAVAILABLE', unsigned, '/box');
  if (!(BOX_RUNNING_STATES as readonly string[]).includes(row.state) || row.state === 'warm') {
    throw refuse('BOX_NOT_READY', `the box is ${row.state}: sign it in once it stands at agent`);
  }
  const { named } = await environmentsWithAddress(row.projectId);
  const base = named.get(req.environment);
  if (!base) {
    throw refuse(
      'BOX_SIGN_IN_NOT_HELD',
      `${req.environment} is no environment of this project with an address. The project's environments hold: ${await heldSaid(row.projectId)}`,
      '/environment',
    );
  }
  const target = new URL(req.path ?? '/', base);
  if (target.origin !== base.origin) {
    throw refuse(
      'BOX_SIGN_IN_NOT_HELD',
      `${req.path} leaves ${req.environment}'s own address ${base.origin}: name a page of it`,
      '/path',
    );
  }
  const signIn: LookSignIn = await lookSignIn(row.projectId, req.environment, req.as);
  if (signIn.kind === 'none') {
    throw refuse(
      'BOX_SIGN_IN_NOT_HELD',
      `${req.environment} names no testing profile with an actor to sign in as. The project's environments hold: ${await heldSaid(row.projectId)}`,
      '/environment',
    );
  }
  if (signIn.kind === 'unknown-actor') {
    throw refuse(
      'BOX_SIGN_IN_NOT_HELD',
      `${signIn.asked} is no actor of testing profile ${signIn.profile}, which ${req.environment} names: it declares ${signIn.actors.join(', ') || 'none'}`,
      '/as',
    );
  }
  if (signIn.kind === 'unsigned') {
    throw refuse(
      'BOX_SIGN_IN_FAILED',
      `actor ${signIn.actor} did not sign in: ${signIn.why}`,
      '/environment',
    );
  }
  const unplaced = placementFault(signIn.session.cookies, target);
  if (unplaced !== null) {
    throw refuse('BOX_SIGN_IN_FAILED', `actor ${signIn.actor} signed in, but ${unplaced}`, '/box');
  }
  const before = await boxShot(boxId).then((s) => (s.ok ? s.bytes : null));
  const why = await placeSession(actor, boxId, signIn.session, target.toString(), runId);
  if (why !== null) {
    throw refuse('BOX_SIGN_IN_FAILED', `actor ${signIn.actor} signed in, but ${why}`, '/box');
  }
  const parts = `Placed as: ${placedParts(signIn.session.cookies, target)}`;
  const settled = await settledPage(actor, boxId, target, runId);
  if (!settled.signedIn) {
    throw refuse(
      'BOX_SIGN_IN_FAILED',
      `actor ${signIn.actor} signed in and the session was placed, but ${settled.why}. ${parts}`,
      '/box',
    );
  }
  const lost = await lostOnReopen(actor, boxId, target, runId);
  if (lost !== null) {
    throw refuse(
      'BOX_SIGN_IN_FAILED',
      `actor ${signIn.actor} signed in once, but ${lost}. ${parts}`,
      '/box',
    );
  }
  const landed = settled.landed;
  const kept = await attachShot(row, before);
  return {
    box: await boxRecord(row),
    signIn: {
      environment: req.environment,
      actor: signIn.actor,
      landedAt: landed ?? target.toString(),
      ...kept,
    },
  };
}
