// The capability check (ISS-1693): an agent about to say a resource is missing calls it with what it wants and
// is told what Forge holds and the door that serves it. A tool and a count, never a refusal (`VISION:
// kernel-hard-policy-soft`); a found ask is counted per project, day and kind (`held-asks.ts`).

import type {
  CapabilityAudience,
  CapabilityCheckAnswer,
  CapabilityHeld,
  CapabilityKind,
  CapabilityMissingGrant,
} from '@forge/contracts/capability-check';
import { sourceDoorSaid } from '../integrations/source-host/index.js';
import { logger } from '../lib/logger.js';
import { loginRouteDoor } from '../project-config/index.js';
import { countHeldAsk } from './held-asks.js';
import { holdersFor, holdersSaid, wantsHumanStep } from './holders-said.js';
import { type Holdings, readHoldings } from './holdings.js';
import { oneTimeUnheldSaid } from './one-time-code.js';
import { capabilityPorts, type DeployRoute } from './ports.js';
import { repositoryHeld } from './repository-held.js';
import { secretDoor, secretWhat } from './secret-route-words.js';

/** What each kind's words look like; a plain reading of the agent's own sentence, reported back as read. */
const WORDS: Readonly<Record<Exclude<CapabilityKind, 'other'>, RegExp>> = {
  browser:
    /\b(browser|chrome|chromium|playwright|headless|screen|screenshot|emulator|android|desktop app|forge box|a box|ui|see the page|open the (page|site|app))\b/i,
  account:
    /\b(accounts?|log ?ins?|log in|sign[- ]?in|credentials?|password|username|tester|test user|test account|demo user|live test|session)\b/i,
  key: /\b(keys?|tokens?|api[- ]?keys?|secrets?|variables?|env var|passphrase)\b/i,
  repository:
    /\b(repo|repos|repository|repositories|source[- ](host|binding)|github|gitlab|(pull|merge) requests?)\b/i,
  environment:
    /\b(environments?|staging|preview|production|live site|test (site|server|env)|dev server|url|host|endpoint|deployment)\b/i,
};

/** A want for a client app's report intake key (scope `report`, ISS-1975), as an agent words it. */
const INTAKE = /\b(intake|report[- ]?(scope|key|token)|report scope)\b/i;

const VALUE_READ = /\b(values?|reveal(ed|ing)?|plain ?text|decrypt(ed)?)\b/i;

function valueReaderLine(projectId: string): string {
  return ` Who may read a value: a credential holding env.manage, a person's or an agent's, reveals a Variables value at POST /api/projects/${projectId}/variables/<variable>/reveal with no approval step, and each reveal is audited (who, which credential, when, from where), never the value; a run reads its environment's variables through its run door.`;
}
/** A want for a one-time sign-in code, which no test account's password or stored key stands for. */
const ONE_TIME =
  /\b(totp|mfa|2fa|otp|one[- ]time (code|password|passcode)|authenticator|two[- ]factor|verification code|sign[- ]?in code)\b/i;
const ONE_TIME_HELD = /totp|mfa|2fa|otp|authenticator/i;

const DEPLOY = /\b(re-?deploy\w*|deploy(s|ed|ing|ment|ments)?|restart\w*|roll ?out)\b/i;

export function wantsDeploy(want: string): boolean {
  return DEPLOY.test(want);
}

function heldRoute(
  r: DeployRoute,
  projectId: string,
  audience: CapabilityAudience,
): CapabilityHeld {
  const room = 'support.ask_master to order it: a room orders no deploy';
  if (r.via === 'connection') {
    return {
      kind: 'environment',
      name: `deploy://${r.provider}${r.label ? `/${r.label}` : ''}`,
      what: `this project's ${r.provider} deploy connection: no server approval is asked; a release run that reaches production checks its release approval first`,
      door:
        audience !== 'master'
          ? room
          : r.deployDoor
            ? `${r.deployDoor.replace(':projectId', projectId)} (deploys.run); GET .../integrations/${r.provider}/targets lists what it deploys`
            : `GET /api/projects/${projectId}/config names the environment deployed through it`,
    };
  }
  const acts = r.acts.map(
    (a) =>
      `${a.action} ${a.needsApproval ? 'waits for an approval unless an Auto grant covers it' : 'runs at once'}`,
  );
  return {
    kind: 'environment',
    name: `service://${r.server}/${r.service}`,
    what: `this project's service ${r.service} on ${r.server} (${r.environment}): ${acts.length > 0 ? acts.join(', ') : 'the machine offers no deploy or restart'}`,
    door:
      audience !== 'master'
        ? room
        : `POST /api/projects/${projectId}/servers/commands { "server": "${r.server}", "service": "${r.service}", "action": "${r.acts[0]?.action ?? 'status'}" } (servers.command)`,
  };
}

function withRoutes(
  answer: Omit<CapabilityCheckAnswer, 'counted'>,
  routes: readonly DeployRoute[],
  audience: CapabilityAudience,
): Omit<CapabilityCheckAnswer, 'counted'> {
  const held = routes.map((r) => heldRoute(r, answer.projectId, audience));
  const say =
    held.length > 0
      ? `Forge holds ${held.length} deploy route${held.length === 1 ? '' : 's'} for this project: ${held.map((h) => `${h.name} (${h.what})`).join('; ')}. Order it through the door named on each.`
      : 'Forge holds no deploy route for this project: no service of it on any machine and no deploy connection. An environment address is not a route; say no route is held, and that a project admin adds one.';
  const kinds: CapabilityKind[] = answer.kinds.filter((k) => k !== 'other');
  if (!kinds.includes('environment')) kinds.push('environment');
  const all = [
    ...held,
    ...answer.held.filter((h) => h.kind !== 'environment' || held.length === 0),
  ];
  return {
    ...answer,
    kinds,
    held: all,
    heldNone: kinds.filter((k) => !all.some((h) => h.kind === k)),
    say,
  };
}

/** Whether the want is for a report-scope intake key. */
export function wantsIntakeKey(want: string): boolean {
  return INTAKE.test(want);
}

/**
 * The grant a want for an intake key lacks, or none where a live one is held (ISS-1987): a live-check
 * step with no such key skipped its criteria silently, nothing naming the grant or the door. The
 * mint is the owner's (`project.admin`); the skip reason is the line a judge records.
 */
export function missingGrantsOf(
  want: string,
  holdings: Holdings,
  projectId: string,
): CapabilityMissingGrant[] {
  if (!wantsIntakeKey(want) || holdings.intakeKeys.length > 0) return [];
  const door = `POST /api/projects/${projectId}/feedback/server-keys { product, scope: "report" } (project.admin: the owner's grant; the secret is shown once, so store it as a project secret the judging step reads)`;
  return [
    {
      grant: 'a report-scope intake key for this project (no live one is minted)',
      door,
      skipReason:
        'no report-scope intake key is granted to this live-check step, so the report intake could not be exercised; the owner grants one through POST …/feedback/server-keys with scope report',
    },
  ];
}

/** The kinds a sentence names, in the order of `CAPABILITY_KINDS`; empty where it names none. */
export function kindsOfWords(want: string): Exclude<CapabilityKind, 'other'>[] {
  const words = want.replace(/_/g, ' ');
  return (['account', 'browser', 'key', 'environment', 'repository'] as const).filter((k) =>
    WORDS[k].test(k === 'environment' ? words.replace(/source[- ]host/gi, '') : words),
  );
}

function originWanted(holdings: Holdings, kinds: readonly CapabilityKind[]): string {
  const wanting = holdings.accounts.filter((a) => a.needsOrigin);
  if (wanting.length === 0 || !(kinds.includes('account') || kinds.includes('other'))) return '';
  const names = wanting.map((a) => `${a.profile}/${a.actor}`).join(', ');
  return ` Test account ${names} is stored but not usable: its last sign-in was refused, and its secret names no \`signInOrigin\` the app may need. Set it with PATCH …/variables/<its variable id> {"set":{"signInOrigin":"<web origin>"}}.`;
}

/** What Forge holds of each kind, with the door that serves it for the agent that asked. */
export function heldOf(
  holdings: Holdings,
  projectId: string,
  audience: CapabilityAudience,
): CapabilityHeld[] {
  const master = audience === 'master';
  const held: CapabilityHeld[] = [];
  for (const k of holdings.intakeKeys) {
    held.push({
      kind: 'key',
      name: `intake-key:${k.product}`,
      what: `a live report-scope intake key of product ${k.product} (prefix ${k.prefix}…): files POST …/feedback/report and nothing else; its secret was shown once at mint, so a judging step holds it only from a project secret`,
      door: master
        ? `GET /api/projects/${projectId}/feedback/server-keys lists it (project.admin); a judge reads the secret through the project secret that stores it`
        : 'a room never holds a value: support.ask_master for what it needs done with it',
    });
  }
  for (const a of holdings.accounts) {
    if (a.unaddressed) {
      held.push({
        kind: 'account',
        name: `${a.profile}/${a.actor}`,
        what: `a test account, role ${a.role}, that cannot sign in yet: its secret names no sign-in address (\`loginRoute\`), so judge-login and a box sign-in refuse it`,
        door: master
          ? `add the address, never reading or retyping the password: ${loginRouteDoor(a.unaddressed)}`
          : 'support.ask_master to add its sign-in address; a room never holds the value',
      });
      continue;
    }
    if (a.needsOrigin) continue;
    held.push({
      kind: 'account',
      name: `${a.profile}/${a.actor}`,
      what: `a test account, role ${a.role}${a.environments.length > 0 ? `, signs in on ${a.environments.join(', ')}` : ', on no environment yet: an environment names the profile in its `testing`'}`,
      door: master
        ? `forge-runner api 'jobs/self/testing-profiles/${a.profile}/secrets?actor=${a.actor}${a.environments[0] ? `&environment=${a.environments[0]}` : ''}' (a master outside a run reads it by name, recorded), or sign a box in with forge-runner judge-login`
        : 'support.look { thread, environment, path } signs in as it; a room never holds the value',
    });
  }
  for (const name of holdings.strayTestSecrets) {
    held.push({
      kind: 'account',
      name: `secret://test/${name}`,
      what: 'a test-scope secret stored for this project that no testing profile names yet',
      door: master
        ? `name it as an actor of a testing profile (GET /api/projects/${projectId}/config, then PUT the profile), then read it as an actor`
        : 'support.ask_master to name it as a testing-profile actor',
    });
  }
  for (const s of holdings.secrets) {
    const route = holdings.secretRoutes[s];
    held.push({
      kind: 'key',
      name: `secret://${s}`,
      what: secretWhat(route),
      door: master
        ? secretDoor(projectId, `secret://${s}`, route)
        : 'a room never holds a value: support.ask_master for what it needs done with it',
    });
  }
  for (const v of holdings.variables) {
    const env = v.environment ?? '<environment>';
    held.push({
      kind: 'key',
      name: `variable://${v.key}${v.environment ? `@${v.environment}` : ''}`,
      what: `a secret-typed Variables entry ${v.key}, set for ${v.environment ?? 'every environment'}: held, its value is handed to a run or a master on that environment, never listed here`,
      door: master
        ? `GET /api/jobs/self/variables/${env}?project=${projectId} (a master reads it as itself; a protected variable stays withheld until its work has landed or a person's ruling opens it), or GET /api/jobs/<run>/variables/${env} from a declared run`
        : 'a room never holds a value: support.ask_master for what it needs done with it',
    });
  }
  for (const e of holdings.environments) {
    held.push({
      kind: 'environment',
      name: e.name,
      what: `${e.tier} environment${master && e.url ? ` at ${e.url}` : ''}${e.testing ? `, testing profile ${e.testing}` : ', no testing profile'}`,
      door: master
        ? `GET /api/projects/${projectId}/config (the project document's environments)`
        : 'support.project reads the project document; support.look walks it',
    });
  }
  for (const b of holdings.boxes) {
    held.push({
      kind: 'browser',
      name: `forge-box ${b.mode}`,
      what: `a Forge Box ${b.mode} a person can watch, served by ${b.devices} bound device${b.devices === 1 ? '' : 's'} (${b.online} online)`,
      door: master
        ? `POST /api/projects/${projectId}/boxes { mode: "${b.mode}", issueId, criterion } or forge_box open; guide boxes`
        : 'support.look { thread, environment, path } opens one on your project',
    });
  }
  if (holdings.source) held.push(...repositoryHeld(holdings.source, projectId, master));
  return held;
}

const STOP = new Set([
  'a',
  'an',
  'the',
  'my',
  'our',
  'this',
  'that',
  'some',
  'any',
  'to',
  'use',
  'get',
  'need',
  'no',
  'have',
  'has',
  'i',
  'we',
  'api',
  'new',
  'valid',
  'working',
  'another',
  'other',
  'real',
  'one',
  'something',
  'anything',
  'with',
  'for',
  'of',
  'in',
  'on',
  'and',
  'or',
  'it',
  'is',
  'can',
  'me',
  'please',
  'want',
  'do',
  'from',
]);

/**
 * The specific thing a want names, minus the kind words and filler, which no held item's name may match:
 * after "for/of", the words before a key or account word, a proper noun anywhere, an identifier whole.
 */
export function namedThingsOf(want: string): string[] {
  const isKind = (w: string) => Object.values(WORDS).some((re) => re.test(w));
  const plain = (w: string) => w.length > 1 && /[a-z0-9]/.test(w) && !STOP.has(w) && !isKind(w);
  const split = (s: string) => s.toLowerCase().split(/[^a-z0-9._-]+/);
  const after = /\b(?:for|of)\s+(.+)$/i.exec(want)?.[1] ?? '';
  const things = split(after).filter(plain);
  const words = split(want).filter(Boolean);
  const add = (w: string | undefined) => {
    if (w && plain(w) && !things.includes(w)) things.push(w);
  };
  const leads = (w: string) => WORDS.key.test(w) || WORDS.account.test(w);
  words.forEach((w, i) => {
    if (w.includes('_')) add(w);
    if (!leads(w)) return;
    let j = i - 1;
    while (j >= 0 && (STOP.has(words[j] ?? '') || leads(words[j] ?? ''))) j--;
    const compound: string[] = [];
    for (; j >= 0 && plain(words[j] ?? ''); j--) compound.unshift(words[j] ?? '');
    compound.forEach(add);
  });
  for (const w of want.trim().split(/\s+/).slice(1)) if (/^[A-Z]/.test(w)) add(split(w)[0]);
  if (kindsOfWords(want).length === 0) for (const w of words) add(w);
  return things;
}

const squeeze = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
const partsOf = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
const sameWord = (a: string, b: string) => a === b || a === `${b}s` || b === `${a}s`;

/** Whether `text` names `thing`: one word matches a whole word of it (auth is not authorization), several their run. */
function names(text: string, thing: string): boolean {
  const parts = partsOf(thing);
  const [one] = parts;
  if (!one) return false;
  if (parts.length > 1) return squeeze(text).includes(parts.join(''));
  return partsOf(text).some((w) => sameWord(w, one));
}

function carries(h: CapabilityHeld, thing: string): boolean {
  return names(h.name, thing) || (h.kind !== 'key' && names(h.what, thing));
}

/**
 * The named things no held item carries, whatever kind the words read as (ISS-1693, ISS-2092 c9): where
 * every thing the want names is carried by none, the check says it is not held by name and the ask is
 * not counted as one for a held resource. Empty where the want names nothing, where any named thing is
 * held, or where it asks a browser or environment (held by kind, never by a name).
 */
export function notHeldByName(
  want: string,
  held: readonly CapabilityHeld[],
  asked: readonly CapabilityKind[],
): string[] {
  const kinds = asked.filter((k) => k !== 'other');
  if (kinds.some((k) => k !== 'key' && k !== 'account')) return [];
  const things = namedThingsOf(want);
  if (held.length === 0 || things.length === 0) return [];
  const unnamed = things.filter((w) => !held.some((h) => carries(h, w)));
  return unnamed.length === things.length ? unnamed : [];
}

function keysCarryingAccountWant(
  every: readonly CapabilityHeld[],
  asked: readonly CapabilityKind[],
  byKind: readonly CapabilityHeld[],
  things: readonly string[],
): CapabilityHeld[] {
  if (!asked.includes('account') || asked.includes('key')) return [];
  const missed = things.filter((w) => !byKind.some((h) => carries(h, w)));
  return every.filter((h) => h.kind === 'key' && missed.some((w) => carries(h, w)));
}

export function lookupLine(
  projectId: string,
  asked: readonly CapabilityKind[],
  audience: CapabilityAudience,
  lead = 'Before you call it missing',
): string {
  if (!asked.some((k) => k === 'key' || k === 'account')) return '';
  return audience === 'master'
    ? ` ${lead}, look across every project you can read: GET /api/projects/${projectId}/variables/stored-where?q=<its name in a few words> (MCP config.stored_where); a hit in another project is held there, not missing.`
    : ` ${lead}, support.ask_master to look it up across the projects it can read: another may hold it.`;
}

/** The answer for `want`, from the holdings read for `projectId`; pure over its inputs. */
export function answerOf(
  projectId: string,
  want: string,
  holdings: Holdings,
  audience: CapabilityAudience,
  named?: CapabilityKind,
): Omit<CapabilityCheckAnswer, 'counted'> {
  if (ONE_TIME.test(want)) return oneTimeAnswer(projectId, want, holdings, audience, named);
  if (wantsHumanStep(want)) return humanStepAnswer(projectId, want, holdings, audience, named);
  const fromWords = kindsOfWords(want);
  const kinds: CapabilityKind[] = named ? [named] : fromWords.length > 0 ? fromWords : ['other'];
  const asked = kinds.filter((k) => k !== 'other');
  const every = heldOf(holdings, projectId, audience);
  // a kind the words did not name is told whole, never guessed away: an agent's sentence is not a schema
  const byKind = asked.length > 0 ? every.filter((h) => asked.includes(h.kind)) : every;
  const things = namedThingsOf(want);
  const elsewhere = keysCarryingAccountWant(every, asked, byKind, things);
  const held = every.filter((h) => byKind.includes(h) || elsewhere.includes(h));
  const heldNone = asked.filter((k) => !held.some((h) => h.kind === k));
  const unnamed = notHeldByName(want, held, asked);
  const variablesHeld = held.filter((h) => h.name.startsWith('variable://')).map((h) => h.name);
  const lookup = lookupLine(projectId, asked.length > 0 ? asked : ['key'], audience);
  const items = `${asked.length > 0 ? `${asked.join('/')} ` : ''}item${held.length === 1 ? '' : 's'}`;
  const unheld = asked.includes('account') && (unnamed.length > 0 || held.length === 0);
  const holders = unheld ? holdersFor(holdings.holders ?? [], 'account', things) : [];
  const owed = asked.includes('account')
    ? holdersSaid(holders, 'account', projectId, audience)
    : null;
  const said =
    unnamed.length > 0 && variablesHeld.length > 0
      ? `Forge holds ${held.length} ${items} for this project, and none is named for ${unnamed.join(' ')}; the project does hold secret-typed variables (${variablesHeld.join(', ')}). Read those through the door named on each before you ask anyone: the one you want may be among them under another name.`
      : unnamed.length > 0
        ? `Forge holds nothing named for ${unnamed.join(' ')} in this project: none of the ${held.length} ${items} it holds carries that name, so offer none of them instead.${lookup} Where none does, it is not held${owed ? `. ${owed}` : ', and the owner supplies it: say so in one line.'}`
        : held.length === 0
          ? `Forge holds nothing of ${asked.join(', ') || 'any kind'} for this project.${lookup} Where nothing holds it, that is the one case where it is missing${owed ? `. ${owed}` : ", and the owner's to supply; say so in one line."}`
          : `Forge already holds ${held.length} thing${held.length === 1 ? '' : 's'} that answer${held.length === 1 ? 's' : ''} this: use the door named on each, and do not tell anyone it is missing or ask for it.${heldNone.length > 0 ? ` It holds none of ${heldNone.join(', ')}.` : ''}${lookupLine(projectId, asked, audience, 'If none of them is the one you named')}`;
  const said2 = `${said}${originWanted(holdings, kinds)}`;
  const valued =
    kinds.includes('key') && VALUE_READ.test(want)
      ? `${said2}${valueReaderLine(projectId)}`
      : said2;
  const unbound = holdings.source && !holdings.source.bound.some((b) => b.active);
  const say =
    kinds.includes('repository') && holdings.source && unbound
      ? `${sourceDoorSaid(holdings.source)} ${kinds.length > 1 ? valued : ''}`.trim()
      : valued;
  const missingGrants = missingGrantsOf(want, holdings, projectId);
  const missing = missingGrants[0];
  const notHeld = unnamed.length > 0 && variablesHeld.length === 0;
  return {
    projectId,
    asked: want,
    kinds,
    read: named ? 'named' : 'from-words',
    held: notHeld ? [] : held,
    heldNone: notHeld ? kinds : heldNone,
    ...(holders.length > 0 ? { holders } : {}),
    ...(missing
      ? {
          missingGrants,
          say: `${say} Grant missing: ${missing.grant}; granted through ${missing.door}. A judging run that needs it and holds none records its criterion \`skipped\` with the why: "${missing.skipReason}".`,
        }
      : { say }),
  };
}

/** A step only a person may take (ISS-2396 c8): answered by who the project records as taking it, never a test account. */
function humanStepAnswer(
  projectId: string,
  want: string,
  holdings: Holdings,
  audience: CapabilityAudience,
  named?: CapabilityKind,
): Omit<CapabilityCheckAnswer, 'counted'> {
  const fromWords = kindsOfWords(want);
  const kinds: CapabilityKind[] = named ? [named] : fromWords.length > 0 ? fromWords : ['other'];
  const holders = holdersFor(holdings.holders ?? [], 'step', [want]);
  return {
    projectId,
    asked: want,
    kinds,
    read: named ? 'named' : 'from-words',
    held: [],
    heldNone: kinds.filter((k) => k !== 'other'),
    ...(holders.length > 0 ? { holders } : {}),
    say: holdersSaid(holders, 'step', projectId, audience),
  };
}

/** A TOTP or MFA want (ISS-2092 c9) is answered only by an item naming one, never a test account; else by whose it is (ISS-2413 c5). */
function oneTimeAnswer(
  projectId: string,
  want: string,
  holdings: Holdings,
  audience: CapabilityAudience,
  named?: CapabilityKind,
): Omit<CapabilityCheckAnswer, 'counted'> {
  const kinds: CapabilityKind[] = named ? [named] : ['key'];
  const held = heldOf(holdings, projectId, audience).filter((h) => ONE_TIME_HELD.test(h.name));
  const say =
    held.length > 0
      ? `Forge holds ${held.map((h) => h.name).join(', ')}, named for a one-time code: use the door named on each.`
      : oneTimeUnheldSaid(projectId, want, holdings.environments, audience);
  return {
    projectId,
    asked: want,
    kinds,
    read: named ? 'named' : 'from-words',
    held,
    heldNone: held.length > 0 ? [] : kinds.filter((k) => k !== 'other'),
    say,
  };
}

/**
 * The check: read what the project holds, answer, and count the ask once per kind it found held. A
 * count that cannot be written is logged and the answer still goes: the check is the agent's help, and
 * its count is the audit's.
 */
export async function checkHoldings(input: {
  projectId: string;
  want: string;
  kind?: CapabilityKind;
  audience: CapabilityAudience;
}): Promise<CapabilityCheckAnswer> {
  const holdings = await readHoldings(input.projectId);
  const read = answerOf(input.projectId, input.want, holdings, input.audience, input.kind);
  const routes = wantsDeploy(input.want)
    ? await capabilityPorts().deployRoutesOf(input.projectId)
    : null;
  const answer = routes === null ? read : withRoutes(read, routes, input.audience);
  // only a kind the agent named, or the words did, is an ask for it: a sentence that names none is told
  // everything held and counted as none, so a vague ask never inflates a kind
  const notByName = notHeldByName(input.want, answer.held, answer.kinds).length > 0;
  const found = notByName
    ? []
    : answer.kinds.filter(
        (k) =>
          answer.held.some((h) => h.kind === k) && !(k === 'environment' && routes?.length === 0),
      );
  let counted = false;
  try {
    for (const kind of found) await countHeldAsk(input.projectId, kind);
    counted = found.length > 0;
  } catch (err) {
    logger.error(
      { err: (err as Error).message, projectId: input.projectId },
      'capabilities: an ask for a held resource could not be counted, the answer is given',
    );
  }
  return { ...answer, counted };
}
