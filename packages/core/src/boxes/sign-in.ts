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

/** The acts that put `session` in the box's browser, then open `url` signed in. */
export function sessionSteps(session: BrowserSession, url: string): SessionStep[] {
  const steps: SessionStep[] = session.cookies.map((c) => {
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

/** The page a box stands on, read by `get url`; null where the box did not answer it. */
async function landedAt(actor: BoxActor, boxId: string, runId?: string): Promise<string | null> {
  const done = await agentAct(actor, boxId, ['get', 'url'], runId);
  return done.act.state === 'done' ? (done.act.stdout ?? '').trim() || null : null;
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
  if (row.mode !== 'browser') {
    throw refuse('BOX_MODE_UNAVAILABLE', `a ${row.mode} box has no browser to sign in`, '/box');
  }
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
  const before = await boxShot(boxId).then((s) => (s.ok ? s.bytes : null));
  const why = await placeSession(actor, boxId, signIn.session, target.toString(), runId);
  if (why !== null) {
    throw refuse('BOX_SIGN_IN_FAILED', `actor ${signIn.actor} signed in, but ${why}`, '/box');
  }
  const landed = await landedAt(actor, boxId, runId);
  const at = urlOf(landed ?? undefined);
  if (at && LOGIN_PAGE.test(at.pathname) && !LOGIN_PAGE.test(target.pathname)) {
    throw refuse(
      'BOX_SIGN_IN_FAILED',
      `actor ${signIn.actor} signed in and the session was placed, but the build sent the box to ${at.pathname}: it does not take this session in a browser`,
      '/box',
    );
  }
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
