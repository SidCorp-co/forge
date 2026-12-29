// The guard behind `room-voice-scan.test.ts` (ISS-1483): it reads every string and template literal of
// the files a room's agent or a users' room is handed text from, and returns each that names the
// master, a team or a hand-off as the one acting (`NAMES_THE_HAND`). Nothing is listed per string: a
// sentence added tomorrow is read the day it is written. What a literal may hold anyway is the small
// `ALLOWED` list below, each entry with its reason, and an entry that no longer matches anything fails.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { SaidEntry } from '@forge/contracts/said';
import ts from 'typescript';
import { INTERNAL_WORDS, NAMES_THE_HAND, ROOM_SAID, ROOM_VARS } from './room-voice.js';

/** Where a sentence a room reads is worded: the support module, the chat-room assistant. */
const SCOPE = [/^support\//, /^assistant\/chat-room\//, /^conversations\//];

/** A file elsewhere that imports the room-voice rule says by that import that its text reaches a room. */
const IMPORTS_THE_RULE = /from '(?:\.\.\/support|\.)\/room-voice\.js'/;

/** A name or a code is not a sentence: an act (`support.record`), a door (`master-posts`), an error code. */
const NAMES =
  /forge-ops|support\.[a-z_]+|master-(?:posts?|asks?|tells?|draft-checks|promises|settles|owed)\w*|forge_\w+|[A-Z][A-Z0-9]+_[A-Z0-9_]+/g;

export interface Allowed {
  /** The file (relative to `src/`) the entry covers, or any file where absent. */
  file?: string;
  /** The words it covers, removed before the rule reads the literal; the whole file where absent. */
  phrase?: string;
  /** Why saying it is no relay of whose hand did the work. */
  reason: string;
}

export const ALLOWED: readonly Allowed[] = [
  {
    file: 'support/room-setup-tool.ts',
    reason:
      "the rooms.setup door's description and card (ISS-2327), read by the agent calling it, never posted in a room",
  },
  {
    file: 'support/room-setup-routes.ts',
    reason:
      'the permission the setup door declares (ISS-2327), read in the API contract, not a room',
  },
  {
    file: 'support/room-setup.ts',
    phrase: 'whose rooms its own master voices',
    reason:
      'a refusal of the setup door (ISS-2327), answered to the admin or master calling it, never posted in a room',
  },
  {
    file: 'support/notice-project.ts',
    phrase: 'its master is ',
    reason:
      "a fact of the owners' alarm (ISS-2327), read on their bell and in the technical channel, never relayed to a users' room: the owner acts on which master is absent",
  },
  {
    file: 'support/notice-project.ts',
    phrase: 'no master is placed for it',
    reason:
      "a fact of the owners' alarm (ISS-2327), read on their bell and in the technical channel, never relayed to a users' room: the owner acts on which master is absent",
  },
  {
    file: 'support/notice-project.ts',
    phrase: "its master's box has gone silent",
    reason:
      "a fact of the owners' alarm (ISS-2327), read on their bell and in the technical channel, never relayed to a users' room: the owner acts on which master is absent",
  },
  {
    file: 'support/health.ts',
    phrase: 'message(s) placed for a master have waited over',
    reason:
      "an operator health line (ISS-2193, MASTER_WAIT) read at the support health door, never relayed to a room: it names the master's owed list that holds the wait",
  },
  {
    file: 'support/health.ts',
    phrase: "the master's owed list holds them",
    reason:
      'the same operator health line (ISS-2193, MASTER_WAIT): it names the owed list the wait sits in, read at the health door and never relayed to a room',
  },
  {
    file: 'support/access.ts',
    phrase: "A project's master answers a parked question",
    reason:
      "a refusal read by a master that called a room act without a room session (ISS-1977): it names the master's own doors, and no sentence a room reader reads",
  },
  {
    file: 'support/access.ts',
    phrase:
      'runs an act a project of a room it voices declares (a login created, say) with POST /api/projects/:id/support/master-fixes { rid, thread, tool, args, asker, message, project? }, and cites the answer that agrees with POST /api/projects/:id/support/master-fixes/agree',
    reason:
      "a refusal or next step read by the master at the master-fixes door (ISS-2091): it names the master's own door for a declared act, no sentence a room reader reads",
  },
  {
    file: 'support/access.ts',
    phrase:
      "records a declared decider's go or hold on a release, said in a room it voices, with POST /api/projects/:id/support/master-release-decisions { rid, thread, message, project, version, decision }",
    reason:
      "a refusal or next step read by the master at a room act it cannot make (ISS-2199): it names the master's own door for a release decision, no sentence a room reader reads",
  },
  {
    file: 'support/access.ts',
    phrase:
      "records a project admin's ruling for a production act (or, for any other environment, the owner's ruling), said in a room it voices, with POST /api/projects/:id/support/master-rulings { rid, thread, message, project, act: issue.rule_production | issue.rule, item, ruling: { act, environment } }",
    reason:
      "a refusal read by the master at a room act it cannot make (ISS-2354): it names the master's own door for a ruling, no sentence a room reader reads",
  },
  {
    file: 'support/master-ruling.ts',
    phrase: 'a master voicing the room records',
    reason:
      "the lead of the session act's refusal to a master (ISS-2354): read by the master that called it, naming its own door, no sentence a room reader reads",
  },
  {
    file: 'support/master-ruling.ts',
    phrase: '/support/master-rulings { "rid": "<the room you voice>"',
    reason:
      "the call a master makes, in the session act's refusal to it (ISS-2354): read by the master, no sentence a room reader reads",
  },
  {
    file: 'support/owner-ruling-act.ts',
    phrase: "recorded by the project's master, which voices that room",
    reason:
      "a ruling's `why` on its issue (ISS-2354): it says who recorded the speaker's word, read on the issue page and by a run, never posted in a room",
  },
  {
    file: 'support/access.ts',
    phrase:
      'asks for a credential in a room it voices, with no person carrying it, with POST /api/projects/:id/support/master-secret-links { rid, thread, why, kind, the slot, presign? }',
    reason:
      "a refusal or next step read by the master at the master-secret-links door (ISS-2095): it names the master's own door for a credential, no sentence a room reader reads",
  },
  {
    file: 'support/master-seat.ts',
    reason:
      'a refusal at a master door, read by the agent that called it; a room reader never does',
  },
  {
    file: 'support/master-secret-link.ts',
    phrase: "this door is a project master's (an agent's credential).",
    reason:
      "a refusal or next step read by the master at the master-secret-links door (ISS-2095): it names the master's own door for a credential, no sentence a room reader reads",
  },
  {
    file: 'support/master-secret-link.ts',
    phrase: "is not a room this project's master voices",
    reason:
      "a refusal or next step read by the master at the master-secret-links door (ISS-2095): it names the master's own door for a credential, no sentence a room reader reads",
  },
  {
    file: 'support/master-secret-link.ts',
    phrase: 'a master asks for a slot of its own project',
    reason:
      "a refusal or next step read by the master at the master-secret-links door (ISS-2095): it names the master's own door for a credential, no sentence a room reader reads",
  },
  {
    file: 'support/master-fix.ts',
    phrase:
      "is not a room this project's master voices (its binding carries no `masterVoice`), so no declared act runs from it. A room with its own session proposes with propose_fix; a master runs an act only in a room it voices.",
    reason:
      "a refusal or next step read by the master at the master-fixes door (ISS-2091): it names the master's own door for a declared act, no sentence a room reader reads",
  },
  {
    file: 'support/master-fix.ts',
    phrase: '`GET projects/<projectId>/support/master-fixes?rid=',
    reason:
      "a refusal or next step read by the master at the master-fixes door (ISS-2091): it names the master's own door for a declared act, no sentence a room reader reads",
  },
  {
    file: 'support/propose.ts',
    phrase: 'POST projects/<your projectId>/support/master-fixes/agree',
    reason:
      "a refusal or next step read by the master at the master-fixes door (ISS-2091): it names the master's own door for a declared act, no sentence a room reader reads",
  },
  {
    file: 'support/master-promise.ts',
    phrase: 'its project master voices',
    reason:
      'a refusal read by the master at the master-posts door (ISS-1885): it names the binding that makes a room voiced, no sentence a room reader reads',
  },
  {
    file: 'support/master-voice-stale.ts',
    phrase: "on this project's master",
    reason:
      'the digest handed to the project technical-thread agent (ISS-1965): it tells that agent which owed notes the master never answered, read by the team, never a line a room user reads',
  },
  {
    file: 'support/master-voice-asked.ts',
    phrase: "this project's master",
    reason:
      "a refusal and a digest read by the project master and the technical-thread agent (ISS-1985): they name the master's own ask that went unanswered, no sentence a room user reads",
  },
  {
    file: 'support/master-voice-asked.ts',
    phrase: 'and the master will not ask again',
    reason:
      'the head of the digest handed to the project technical-thread agent (ISS-1985): it says the master will not re-ask a question that went unanswered, read by the team, never a line a room user reads',
  },
  {
    file: 'support/master-voice.ts',
    reason:
      'the refusals of the master voice, read by the admin who saves a binding or the master at its door (ISS-1885): they name the voice a room is given, and no sentence here reaches a room reader',
  },
  {
    file: 'support/agent-projects.ts',
    phrase: "giving 's master the voice",
    reason:
      'a refusal read by the admin who saves the binding or the master at its door (ISS-1885), no sentence a room reads: it names the master voice the room is given, not a hand acting for a person',
  },
  {
    file: 'support/health.ts',
    phrase: 'so it restarts',
    reason:
      'the cause line of a session health read: it tells whoever reads the health to end a stuck session, a step of operating the room, not a hand named to a person (ISS-1791)',
  },
  {
    file: 'support/ops-scope.ts',
    phrase: 'team-only room',
    reason: 'team-only is the name of a room kind (readers: team), not a team acting (ISS-1786)',
  },
  {
    file: 'support/ops-scope.ts',
    phrase: "the team's own room",
    reason: 'names the room kind the asker must use, not a team acting (ISS-1786)',
  },
  {
    file: 'support/master-post-refusals.ts',
    reason:
      'the refusals of the master-posts door, read by the master that posts, never relayed (ISS-1678)',
  },
  {
    file: 'support/case-act.ts',
    phrase: 'so the master’s answer comes back to it',
    reason: 'the case card’s teaching for the agent that opens a case, never said to a room',
  },
  {
    file: 'support/room-session-watch.ts',
    phrase: 'restarts in a row',
    reason: 'the keep-alive notice the owner reads after failed restarts, never a room (ISS-1678)',
  },
  {
    file: 'support/room-session-watch.ts',
    phrase: 'and Forge restarts it no more until it answers',
    reason: 'the keep-alive notice the owner reads after failed restarts, never a room (ISS-1678)',
  },
  {
    file: 'support/room-conduct.ts',
    phrase: 'checked by your master in a case',
    reason:
      'the how-to rule taught to the agent: it says what a step was seen or checked in, never that a master did it',
  },
  {
    phrase: 'waitOn: { role: master }',
    reason:
      'the seat name in the case door’s call, a code like an act name: the agent writes it into the call, never to a room (ISS-1587)',
  },
  {
    file: 'support/file-cards.ts',
    phrase: 'never said to be received, taken or handed on',
    reason:
      'the rule itself, taught to the agent: a file it did not attach is never said to be received',
  },
  {
    phrase:
      'speak as one team: never name a master, a run, a tool or a hand-off as the cause or as who is late, never blame, apologise once at most',
    reason: 'the rule itself, taught to the agent; it is an instruction, never a sentence to say',
  },
  {
    file: 'support/screen.ts',
    phrase: 'team member',
    reason:
      "a person's role in the channel record (owner, team member, user), not a hand-off to anyone",
  },
  {
    file: 'support/room-cards.ts',
    phrase: 'team member',
    reason:
      "a person's role in the channel record (owner, team member, user), not a hand-off to anyone",
  },
  {
    file: 'support/room-cards.ts',
    phrase: 'a project’s master reads a thread',
    reason:
      'the support.thread card names the read a master uses when it describes this door (ISS-2288 c117): teaching for whoever reads the card, never a sentence a room hears',
  },
  {
    file: 'support/case-cards.ts',
    reason:
      'teaches the agent the seats of a case, the project’s master among them: the case is internal and the cards hold that the room hears only its outcome, in the agent’s own words, never a round or whose hand did it',
  },
  {
    file: 'support/removed-doors.ts',
    reason:
      'the refusals of the doors the case replaced, read by the caller that still held the old shape (a master, the orchestrator or an agent); a room never reads them',
  },
  {
    file: 'support/master-tell.ts',
    reason:
      'the notes a master’s facts and need reach the room’s agent as: teaching for the agent, which says only its own words in the room',
  },
  {
    file: 'support/master-technical-tell.ts',
    reason:
      'the need of the owner a master hands the technical thread’s agent, and its refusals, read by the master and the agent; the owner hears the agent’s own post',
  },
  {
    file: 'support/master-post.ts',
    reason: 'the master-posts door: its refusals are read by the master that posts, never relayed',
  },
  {
    file: 'support/process-words.ts',
    reason:
      'the refusal of a reply holding a word of our process, read by the agent that wrote it, never relayed',
  },
  {
    file: 'support/master-report.ts',
    reason: 'the refusal of a report no record backs, read by the master that posts, never relayed',
  },
  {
    file: 'support/master-post-edit.ts',
    reason: 'the master-posts edit door: its refusals are read by the master that edits its post',
  },
  {
    file: 'support/post-edit-door.ts',
    reason: 'the card and schema of the master-posts edit door, read by the master that calls it',
  },
  {
    file: 'support/master-fix-cards.ts',
    reason: 'the cards of the master fix-act doors; they teach the master, a room never reads them',
  },
  {
    file: 'support/rest-cards.ts',
    reason:
      'the cards of the REST doors a master calls; they teach the master, a room never reads them',
  },
  {
    file: 'support/screen.ts',
    phrase: "a master's post is never the team's own report there",
    reason:
      "the master-posts door's refusal for a room its product's people read, read by the master",
  },
  {
    file: 'support/audit-tool.ts',
    reason: 'the audit door masters and builder runs write their audit with; never reaches a room',
  },
  {
    file: 'support/login-failed.ts',
    phrase: "end the room's session so it restarts on the new login",
    reason:
      "the health cause's detail, read by the project's team in Forge to renew the box's login; no room reads it",
  },
  {
    file: 'support/reply-gate.ts',
    phrase: 'never name a master',
    reason:
      'the rule the gate teaches the agent, quoted as the one it checks; not said to a person',
  },
  {
    file: 'support/reply-gate.ts',
    phrase: 'The master handed it over to the team and the builder placed it again.',
    reason:
      'an example of a reply the gate refuses, kept in the gate to test it; not said to a person',
  },
];

export interface Hit {
  file: string;
  line: number;
  text: string;
}

const inScope = (file: string, source: string): boolean =>
  SCOPE.some((re) => re.test(file)) || IMPORTS_THE_RULE.test(source);

const isProduction = (file: string): boolean =>
  /\.tsx?$/.test(file) && !/\.(?:test|fixture)\.tsx?$|\.d\.ts$/.test(file);

/** Every `.ts` file under `dir`, relative to it with `/` separators. */
export function sourceFilesOf(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(relative(dir, p).split(sep).join('/'));
    }
  };
  walk(dir);
  return out.filter(isProduction).sort();
}

const loggedOrImported = (node: ts.Node): boolean => {
  const parent = node.parent;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return true;
  for (let a: ts.Node | undefined = parent; a && !ts.isSourceFile(a); a = a.parent) {
    if (ts.isCallExpression(a) && /^(?:logger|log)\./.test(a.expression.getText())) return true;
  }
  return false;
};

/** Each string or template literal of `source` that names the hand, before the allowed list is applied. */
export function literalsNaming(file: string, source: string): Hit[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const hits: Hit[] = [];
  const visit = (node: ts.Node): void => {
    let text: string | null = null;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) text = node.text;
    else if (ts.isTemplateExpression(node)) {
      text = node.head.text + node.templateSpans.map((s) => s.literal.text).join('\u0000');
    }
    if (text === null) {
      ts.forEachChild(node, visit);
      return;
    }
    // a template's `${...}` holds literals of its own (a refusal inside a call), read too
    if (ts.isTemplateExpression(node)) {
      for (const span of node.templateSpans) visit(span.expression);
    }
    // a sentence has a space; one word is a name, a role or a code
    if (
      /\s/.test(text.trim()) &&
      !loggedOrImported(node) &&
      NAMES_THE_HAND.test(text.replace(NAMES, ''))
    ) {
      hits.push({ file, line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1, text });
    }
  };
  visit(sf);
  return hits;
}

/** What is left of a hit once the allowed words of its file are taken out. */
export function stillNames(hit: Hit): boolean {
  let text = hit.text.replace(NAMES, '');
  for (const a of ALLOWED) {
    if (a.file && a.file !== hit.file) continue;
    if (!a.phrase) return false;
    text = text.split(a.phrase).join('');
  }
  return NAMES_THE_HAND.test(text);
}

/** Every literal in scope under `srcDir` that names the hand, allowed or not. */
export function scanSrc(srcDir: string): Hit[] {
  return sourceFilesOf(srcDir).flatMap((file) => {
    const source = readFileSync(join(srcDir, file), 'utf8');
    return inScope(file, source) ? literalsNaming(file, source) : [];
  });
}

/** The groups of keys a room read renders: waits, acts, rules and reasons of the standing, issue, release, feedback and forecast reads. */
export const ROOM_GROUPS =
  /^(?:standing\.(?:who|act|gate|stuck|risk|effect)|issues\.(?:standing|blocker|rule|gate|pause)|releases\.rule|forecast\.(?:reason|act|event)|feedback\.rule)\./;

/**
 * Whether a key's page text may be said to a room as it is: in a group a room reads, no role, run,
 * device or actor in its words, and no var that carries a name or words someone wrote (but those
 * `ROOM_VARS` names as said). `ROOM_PLAIN` lists exactly these and the test holds the list to this.
 */
export function isPlainCandidate(key: string, entry: SaidEntry): boolean {
  if (!ROOM_GROUPS.test(key) || key in ROOM_SAID) return false;
  if (NAMES_THE_HAND.test(entry.en) || INTERNAL_WORDS.test(entry.en)) return false;
  if (/\brelease run\b|\bno person\b/i.test(entry.en)) return false;
  if (/\{(?:sha|code)\}/.test(entry.en)) return false;
  return Object.entries(entry.vars ?? {}).every(
    ([name, kind]) => !['text', 'name', 'health'].includes(kind) || `${key}.${name}` in ROOM_VARS,
  );
}

/** Where a room's text is built: a direct render of a said-key in these reads skips `roomSay`'s fail-closed rule. */
const RENDER_SCOPE = [/^support\//, /^assistant\/chat-room\//, /^conversations\//, /^forecast\//];

export interface AllowedRender {
  file: string;
  reason: string;
}

/** The files that render a said-key with `sayEn` or `renderSaid` and may, each with why no room reads the result as it is. */
export const ALLOWED_RENDERS: readonly AllowedRender[] = [
  {
    file: 'support/ops-waiting.ts',
    reason:
      "owedBy's answer branch: the act is one of three fixed keys (answer, decide, supply) and the who is the people holding project.write, so no role, device or text a run wrote is rendered",
  },
  {
    file: 'forecast/model.ts',
    reason:
      "the forecast API's own English fields beside `says`, read by the web screens; no room reads them",
  },
  {
    file: 'forecast/delivery.ts',
    reason:
      "the forecast API's own English fields beside `says`, read by the web screens; no room reads them",
  },
];

/** Every direct `sayEn(...)` or `renderSaid(...)` call under `srcDir` in the files a room's text comes from, outside the room wording itself. */
export function directRenders(srcDir: string): Hit[] {
  return sourceFilesOf(srcDir)
    .filter((file) => RENDER_SCOPE.some((re) => re.test(file)) && file !== 'support/room-voice.ts')
    .flatMap((file) => directRendersIn(file, readFileSync(join(srcDir, file), 'utf8')));
}

/** The direct renders in one file's source. */
export function directRendersIn(file: string, source: string): Hit[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const hits: Hit[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === 'sayEn' || node.expression.text === 'renderSaid')
    ) {
      hits.push({
        file,
        line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        text: node.getText().slice(0, 100),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}
