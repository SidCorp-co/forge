// @direct-test-of packages/runner/crates/runner-workspace/assets/forge-master-skill.md
// @direct-test-of packages/core/drizzle/migrations/0822_the_builder_master_and_judge_guides_teach_only_calls_their_doors_accept.sql
// @direct-test-of packages/core/drizzle/migrations/0850_a_batch_judge_is_declared_once_over_every_issue_it_judges.sql
// @direct-test-of packages/core/drizzle/migrations/0907_the_direct_dispatch_page_says_what_a_runs_end_means_for_its_issue.sql
import { readFileSync } from 'node:fs';
import { RUN_NAME_MAX } from '@forge/contracts/run-work';
import { describe, expect, it } from 'vitest';
import { DISPATCH_GUIDE, ISSUE_FLOW_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';

// read as prose, wherever a line wraps
const prose = DISPATCH_GUIDE.body.split(/\s+/).join(' ');

// REQ-79 BC-12, BC-18 (ISS-845, FB-453): direct mode is every fast project outside strict, and it
// lands the way the project lands, so a project whose branches change only by merged MR is never
// pushed past.
describe('the dispatch guide teaches direct mode outside strict, landing by the project route', () => {
  it('selects direct mode by not strict, never by yolo alone', () => {
    expect(prose).toContain('A project whose gate profile is not `strict`');
    expect(prose).not.toContain('A project whose gate profile is `yolo`');
  });

  // ISS-1050: "its own tests" read as the whole suite; only the build and the related tests come first
  it('lands once the batch builds and its related tests pass, the whole suite after the push', () => {
    expect(prose).toContain(
      'as soon as the merged batch compiles with its typecheck and the tests covering the files it touched are green',
    );
    expect(prose).toContain('Every other test, lint and CI follow the push');
    expect(prose).toContain(
      'Where a project rule asks for more before the landing, that rule holds',
    );
    expect(prose).not.toContain('its own tests pass');
  });

  // ISS-1050 (REQ-79 BC-21): a batch leaves what it did not clean to the cleanup run, as debt
  it('records what a batch leaves unclean as debt, never fixed in the batch nor filed as an issue', () => {
    expect(prose).toContain(
      'What the batch leaves unclean (duplicates, code not reused, workarounds, leftovers such as raw buttons or dead components) is recorded as debt through the debts door (`POST /api/projects/:id/debts`), never fixed inside the batch and never filed as an issue',
    );
  });

  it('lands through a change request where the project lands by one, and pushes only where it pushes', () => {
    expect(prose).toContain('Land the batch once, by the route its project lands by');
    expect(prose).toContain('`release.changeRequests`');
    expect(prose).toContain('POST /api/projects/:id/integrations/source/change-requests');
    expect(prose).toContain('Push to the base branch only where the project lands by push');
    expect(prose).not.toContain('Push it to the base branch when');
  });

  it("says in the landing step that a finished run's end leaves its issue in_progress for the holder (ISS-2283 c11)", () => {
    const landing = prose.slice(
      prose.indexOf('Land the batch once'),
      prose.indexOf('Before any mark'),
    );
    expect(landing).toContain(
      "A run's end is not its issue's: a run closed as finished gives back only its lease, and the issue stays at `in_progress` for you, its holder, to land, mark and move",
    );
    expect(landing).toContain(
      'a run that died or was stopped returns its issues to the status they were claimed from',
    );
  });
});

// ISS-845, batch-delivery (owner, 2026-11-01): a master works in batches split by files, never
// issue by issue; a batch lands, releases and is judged once, and no issue carries its own ceremony.
describe('the dispatch guide teaches batches by default', () => {
  it('splits a wave by files and folds what arrives mid-wave into it', () => {
    expect(prose).toContain('### 4. Batch by files');
    expect(prose).toContain('an issue that arrives while it runs joins it');
    expect(prose).toContain('issues that touch the same files ride one branch');
    expect(prose).toContain('File overlap and conflict risk are the only bound');
    expect(prose).not.toContain('Two issues that only share a file are neighbours');
    expect(prose).not.toContain('the second waits for the first to land');
  });

  it('lands, releases and judges a direct batch once, with no per-issue ceremony', () => {
    expect(prose).toContain('It works in batches');
    expect(prose).toContain('Land the batch once');
    expect(prose).toContain('No issue gets its own plan, its own full suite or its own release');
    expect(prose).toContain('the assumption written as one line');
    expect(prose).toContain('Release the batch once, on the minimum bar');
    expect(prose).toContain('one live judge pass over the batch');
    expect(prose).toContain('a red there is fixed forward in the next batch');
    // ISS-1209 (FB-610, epod L-8): a person's screen request is written out, never guessed, and
    // the judge pass checks the screen at the widths people use
    expect(prose).toContain('A screen change a person asked for is not filled by judgement');
    expect(prose).toContain('a screen is checked at the widths the qa guide');
    expect(prose).not.toContain('For each issue it takes');
    expect(prose).not.toContain('gate profile yolo');
    expect(DISPATCH_GUIDE.summary).not.toContain('yolo');
  });

  // ISS-1243 item 22 (owner, 2026-11-15): the epod master hand-built ISS-167 in its own pane for
  // 15+ minutes while a room and eight feedback issues waited, because step 2 offered "Build in this
  // session" as the first choice
  it('hands every build part to subagents and keeps the master session free to answer agents', () => {
    expect(prose).toContain('Hand every build part to a general-purpose subagent');
    expect(prose).toContain(
      "Keep this session free to triage, answer a room agent's ask before any other work (Answering a room agent's ask) and land; build in it only a change too small to brief",
    );
    expect(prose).not.toContain('Build in this session, or hand each file-disjoint part');
    expect(prose).not.toContain('Its master builds instead of dispatching');
  });

  // ISS-1254 (owner, 2026-11-16): parallel builders in one tree read each other's half-written
  // files; each builder now has its own tree off the batch branch, folded in by the master
  it('gives each builder its own worktree off the batch branch, folded and removed by the master', () => {
    expect(prose).toContain('Each builder gets its own worktree and branch off the batch branch');
    expect(prose).toContain(
      '--worktree <repo>/.claude/worktrees/<batch>-<part> --cut <batch-branch>-<part> --from refs/heads/<batch-branch>',
    );
    expect(prose).toContain(
      'a batch branch only this checkout holds is named `refs/heads/<batch-branch>`',
    );
    expect(prose).not.toContain('--from <batch-branch>');
    expect(prose).toContain('no two builders share a tree');
    expect(prose).toContain(
      "Fold each builder's commits into the batch branch (cherry-pick or merge) and close its run once they are folded, which removes the tree its declare cut",
    );
    expect(prose).not.toContain('file-disjoint part');
  });

  // ISS-1048 (owner, 2026-11-06): a master read a batch as any slice of work, split one large issue
  // into mini-batches and released each, and each live red became one more release
  // ISS-1245 (owner, 2026-11-16): a builder holds one of its project's subagent slots, so a direct
  // master declares each builder's run too, and is told by name when its project has none free
  it('declares each direct builder as a run, its slot, refused by name when none is free', () => {
    expect(prose).toContain('Declare its run first, over the issues it builds');
    expect(prose).toContain('the box refuses a builder dispatched without one');
    expect(prose).toContain('`RUN_SLOT_UNAVAILABLE`');
    expect(prose).not.toContain('no shipped role, no declaration');
  });

  // ISS-1444 (FB-843, forge-plugin L-16): a master declared and dispatched a builder on the declare
  // alone, and the issue stood at open through the build; a declare moves no status
  it("takes each declared issue's lease with its run before the builder is dispatched", () => {
    const direct = prose.slice(prose.indexOf('### Direct mode')).replace(/\s+/g, ' ');
    expect(direct).toContain(
      "take each of those issues' lease with that run before the builder is dispatched",
    );
    expect(direct).toContain("-H 'x-forge-run: <run id>'");
    expect(direct).toContain('a declare records the run and moves no status');
    expect(direct).toContain('so the issue stands at `in_progress`');
  });

  // ISS-1473 (FB-871, sid-desk L-11): masters marked merged over a new route never called, a
  // criterion never run, and a question option core always refuses
  it('asks a direct master, before the mark, to call each new route, place each unrun criterion and read a question against held refusals', () => {
    const direct = prose.slice(prose.indexOf('### Direct mode')).replace(/\s+/g, ' ');
    expect(direct).toContain('Before any mark');
    expect(direct).toContain(
      'Every NEW route gets one request as its intended caller, and you see it answer',
    );
    expect(direct).toContain('Each criterion you have not run is recorded as a `decision`');
    expect(direct).toContain('never marked over');
    expect(direct).toContain('is recorded as a `decision`');
    expect(direct).toContain('`POST /api/issues/:id/events`');
    expect(direct).toContain('`until` only for a deliberate hold');
    expect(direct).toContain('A skipped verdict does not let a close through');
    expect(direct).not.toContain('`PUT /api/issues/:id/criteria`), never marked over');
    expect(direct).toContain('Offer a person the production judge only where the project');
    expect(direct).toContain('`delivery.judgedOn`');
    expect(direct).toContain('`GET /api/projects/:id/config`');
    expect(direct).not.toContain('the question door');
  });

  // ISS-1366 (FB-780, epod): a master declared a run, woke a finished builder with SendMessage,
  // and its next dispatch was refused as undeclared. ISS-1637 keeps that rule for a declaration with
  // no `--agent` and adds the way a resume is bound: a run declared for the builder by `--agent`.
  it('never wakes a finished builder while a plain declared run waits, and resumes by a bound declaration', () => {
    const declare = prose.slice(prose.indexOf('### 6. Declare'), prose.indexOf('### 7. Fold'));
    const direct = prose.slice(prose.indexOf('### Direct mode'));
    for (const section of [declare, direct]) {
      expect(section).toMatch(
        /never wake (a finished one|a finished builder|a finished subagent|one) while (a declared run|a run you declared|such a run|one) waits for its dispatch/i,
      );
      expect(section).toContain('`forge-runner run close`');
      expect(section).toContain('--agent');
    }
    expect(declare).toContain('dispatch first, or close the run you will not dispatch');
    expect(direct).toContain('Close the waiting run');
    expect(declare).toContain('refused naming your latest run and the subagent holding it');
  });

  // ISS-1363 (FB-779, epod L-57): a run declared --role runner was refused at dispatch and its
  // issues fell back to open; (FB-778, sid-desk L-8): criteria written onto the record after landing
  it('names the role a builder run is declared as, a model refusal, and criteria on the record first', () => {
    expect(prose).toMatch(/`forge-runner run declare --project [^`]*--role general-purpose`/);
    expect(prose).toContain('or as another role than the one declared');
    expect(prose).toContain("naming a model the box's account allows");
    expect(prose).toContain(
      "each issue's criteria are on its record (`PUT /api/issues/:id/criteria`), never only in its description",
    );
  });

  it('teaches a plain-words name on every run declared, a resumed or direct-mode one too', () => {
    const declare = prose.slice(prose.indexOf('### 6. Declare'), prose.indexOf('### 7. Fold'));
    expect(declare).toContain('**Name every run you declare**');
    expect(declare).toContain('a few plain words of the language your people read');
    expect(declare).toContain(`one over ${RUN_NAME_MAX} characters (`);
    for (const code of ['RUN_NAME_EMPTY', 'RUN_NAME_TOO_LONG', 'RUN_NAME_ONLY_KEYS']) {
      expect(declare).toContain(code);
    }
    const calls = prose.match(/`forge-runner run declare --project [^`]*`/g) ?? [];
    // the sixth declares a run over a room request (migration 1000, ISS-2396 c6), named for what it delivers
    expect(calls).toHaveLength(6);
    for (const call of calls) expect(call).toMatch(/--name "<what it (does|delivers)>"/);
    expect(prose.slice(prose.indexOf('### Direct mode'))).toContain(
      'with a `--name` in plain words',
    );
  });

  it('prints every declare with its required flags, --from only with --cut, and a line for a runner without --name', () => {
    const calls = prose.match(/`forge-runner run declare [^`]*`/g) ?? [];
    expect(calls.length).toBeGreaterThan(2);
    for (const call of calls) {
      const used: string[] = call.match(/--[a-z-]+/g) ?? [];
      expect(used, call).toEqual(expect.arrayContaining(['--project', '--worktree']));
      expect(
        ['--issue', '--requirement', '--request'].some((f) => used.includes(f)),
        call,
      ).toBe(true);
      if (used.includes('--from')) expect(used, call).toContain('--cut');
    }
    expect(prose).toContain('`--from` is taken only with `--cut`');
    if (prose.includes('--name')) {
      expect(prose).toContain(
        "A box whose runner predates the flag refuses it (`unexpected argument '--name'`): declare again without it",
      );
    }
    const skill = readFileSync(
      new URL(
        '../../../runner/crates/runner-workspace/assets/forge-master-skill.md',
        import.meta.url,
      ),
      'utf8',
    );
    expect(skill).toContain('(`--name`)');
    expect(skill.split(/\s+/).join(' ')).toContain('An old runner refuses it: omit it.');
  });

  it('never makes a batch smaller than an issue, and folds a live red into the next batch', () => {
    expect(prose).toContain('A batch is never smaller than an issue');
    expect(prose).toContain('one issue is never split across releases');
    expect(prose).toContain('a large issue is built whole');
    expect(prose).toContain('goes into the next batch, never a release of its own');
  });
});

// ISS-1885: a case waiting on the master is answered in the case before any other work; a person
// waiting in a room thread behind it is told by the master itself.
describe('the dispatch guide names the door of a case waiting on the master', () => {
  it('names the case door and the cases waiting read', () => {
    expect(prose).toContain('### Answering a case waiting on you');
    expect(prose).toContain('Answer it before any other work');
    expect(prose).toContain('`forge-runner api cases/<caseId>/messages -X POST`');
    expect(prose).toContain('`GET /api/projects/:id/cases` lists the cases waiting on you');
    expect(prose).not.toContain('master-asks');
  });
});

// ISS-861 (owner, 2026-11-01): triage writes what helps the run, and no field is a precondition
// of dispatch that core does not itself hold.
describe('the dispatch guide asks for no triage ritual', () => {
  it('holds no run back on a missing complexity and asks no confirmation record', () => {
    expect(prose).not.toContain('No run is dispatched on an issue holding no `complexity`');
    expect(prose).not.toContain('a `confirmation` record');
    expect(prose).toContain('A candidate that survives goes into the batch');
  });

  it('still names the refusals the box and core hold', () => {
    for (const kernel of ['ISSUE_SCOPE_HELD', 'ISSUE_AT_REST', 'forge-runner run declare']) {
      expect(prose).toContain(kernel);
    }
  });
});

// ISS-1885 (REQ-128, owner 2026-12-17): every room is voiced by its project's master, so the guide
// teaches one door, master-posts, and no relay through a bot or a room agent.
describe('the dispatch guide names the one door a master answers a room through', () => {
  it('names master-posts with its body, the context door, and the thread read first', () => {
    expect(prose).toContain('{"text":"…","rid":"<room id>","thread":"<message id>"}');
    expect(prose).toContain('`GET /api/projects/:id/support/context?rid=&thread=&q=`');
    expect(prose).toContain('`GET /api/projects/:id/support/master-posts/threads/:thread?rid=`');
    expect(prose).toContain('Every room your project binds is voiced by you');
  });

  it('teaches no relay: no master-tells, no bot to hand facts, no room agent to answer through', () => {
    for (const gone of [
      'master-tells',
      'hand its bot',
      "hand the room's bot",
      'SUPPORT_MASTER_POST_USERS_ROOM',
      'SUPPORT_MASTER_POST_NOT_A_REPORT',
      'SUPPORT_MASTER_POST_ROOM_SESSION',
      'SUPPORT_RELAY_CLOSED',
    ]) {
      expect(prose).not.toContain(gone);
    }
  });

  it('names the refusals of a post, the file rule and the edit window', () => {
    for (const code of [
      'SUPPORT_ROOM_UNKNOWN',
      'SUPPORT_ROOM_SWITCHED_OFF',
      'SUPPORT_THREAD_OF_ANOTHER_ROOM',
      'SUPPORT_THREAD_UNKNOWN',
      'SUPPORT_MASTER_POST_FILE',
      'SUPPORT_POST_EDIT_WINDOW_PASSED',
    ]) {
      expect(prose).toContain(code);
    }
  });
});

// ISS-1006 round 2: a decision raised before its asker was taught reads "No summary"; the master that
// finds one of its project's writes the plain text onto it, one sentence where it reads its method.
describe('the dispatch guide teaches the master to write a pending decision its plain text', () => {
  it('names the read that finds one and the door that writes it', () => {
    expect(prose).toContain(
      'An open question of this project with `plain: null` (`GET /api/questions?projectId=<id>&status=open`)',
    );
    expect(prose).toContain('write it, `PUT /api/questions/:id/plain` `{ plain }`');
    expect(prose).toContain('never let an ISS-, REQ- or BC- key carry the meaning');
  });
});

// ISS-946, ISS-1268 BR: a channel agent's session runs as a background session in its room, which
// its owner watches as a master is watched
describe('the dispatch guide gives the command that attaches to a channel agent', () => {
  it("names the room agent's attach, and no tmux pane", () => {
    expect(DISPATCH_GUIDE.body).toContain('`forge-runner chat attach <slug>`');
    expect(DISPATCH_GUIDE.body).not.toContain('forge-chat-<slug>`');
  });

  // ISS-1268: a master is a background session, opened by project rather than by pane
  it('names the command that opens a master session live', () => {
    expect(DISPATCH_GUIDE.body).toContain('`forge-runner master attach <slug>`');
    expect(DISPATCH_GUIDE.body).not.toContain('attach -t forge-master-');
  });
});

// ISS-1473 (describe kept from ISS-1466, whose relay teaching ISS-1885 deleted)
describe('the dispatch guide teaches the decision record', () => {
  it('teaches the decision record in the shape the door takes', () => {
    expect(prose).toContain(
      '`fields` is a list of `{ key, value }` with keys `decision`, `why` and `until`',
    );
    expect(prose).not.toContain('fields: { decision, why');
  });
});

// ISS-1568 c2, rewritten by ISS-1885: the forge-master skill (runner asset) teaches who speaks in a room
describe('the forge-master runner skill teaches who speaks in a room', () => {
  const skill = readFileSync(
    new URL(
      '../../../runner/crates/runner-workspace/assets/forge-master-skill.md',
      import.meta.url,
    ),
    'utf8',
  ).replace(/\s+/g, ' ');
  // ISS-1885 (REQ-128 r5, owner 2026-12-17): in a converted room the master is the voice; an
  // unconverted room keeps its agent and the facts hand-over.
  it('makes the master the voice of a converted room and keeps the hand-over for the rest', () => {
    expect(skill).toContain('In a room your project has converted, you are the one who answers');
    expect(skill).toContain(
      'A room not yet converted keeps its room agent, and there what a person should hear still goes to that agent as facts',
    );
    expect(skill).toContain('while you wait on anyone the thread says whom and for what');
    expect(skill).toContain('How to read, whom to ask and what to keep: the `forge-master` guide.');
    expect(skill).not.toContain('You never answer in a room.');
  });
});

// ISS-1637: builders are cut by scope, so the guide, the skill and the pass text a master reads all
// teach asking `run owner` first, live intake by resume, hand-over by cache window or half the context,
// and one commit for a cluster, with no fixed token cap.
describe('a master is taught to cut builders by scope (ISS-1637)', () => {
  const skill = readFileSync(
    new URL(
      '../../../runner/crates/runner-workspace/assets/forge-master-skill.md',
      import.meta.url,
    ),
    'utf8',
  ).replace(/\s+/g, ' ');

  it('asks whether a running builder owns the scope before it dispatches, in every text it reads', async () => {
    expect(prose).toContain('A builder per scope, not per issue');
    expect(prose).toContain('Ask before you dispatch');
    expect(prose).toContain('`forge-runner run owner --scope <scope>');
    expect(skill).toContain('Builders serve scopes');
    expect(skill).toContain('`forge-runner run owner --scope <scope>`');
    const { NUDGE, DIRECT_ORDER } = await import('../masters/pass-order.js');
    expect(NUDGE).toContain('forge-runner run owner --scope <scope>');
    expect(DIRECT_ORDER).toContain('forge-runner run owner --scope <scope>');
    expect(DIRECT_ORDER).toContain('cut by scope');
  });

  it('hands a new, reopened or commented issue to the running builder by a resume that binds its run', () => {
    expect(prose).toContain(
      'An issue that is new, reopened or commented while a scope builder runs',
    );
    expect(prose).toContain('--scope <scope> --agent <its agent id>');
    expect(prose).toContain('A resume makes no Agent call, so the declaration binds the run');
    expect(prose).toContain('Never dispatch a second builder for a scope one holds');
  });

  it('hands over in two cases, the cache window and half the context, with no fixed token cap', () => {
    expect(prose).toContain('idle past the prompt cache window (about 55 minutes)');
    expect(prose).toContain('context has passed about half of its window');
    expect(prose).toContain('a summary');
    for (const text of [prose, skill]) expect(text).not.toMatch(/\b150\s?k\b|150,?000/i);
  });

  it('lands intertwined changes as one commit carrying every key, each issue marked at that sha', () => {
    expect(prose).toContain('ends its subject in every key it carries');
    expect(prose).toContain('the mark and the release roster take one sha for several issues');
    // the builder reads the issue-flow guide, which no longer says one key per commit
    const flow = ISSUE_FLOW_GUIDE.body.split(/\s+/).join(' ');
    expect(flow).toContain('ends its subject in every key it carries');
    expect(flow).not.toContain('its key in its own commit subject');
  });

  it('keeps no forge-integrator text beside it', () => {
    expect(`${prose} ${skill}`.toLowerCase()).not.toContain('forge-integrator');
  });
});

describe('a batch judge is declared once over every issue it judges', () => {
  const example =
    '`forge-runner run declare --project <slug> --issue <key>,<key> --name "<what it does>" --worktree <tree> --role qa`';
  const direct = prose.slice(prose.indexOf('### Direct mode'));
  const declareStep = prose.slice(prose.indexOf('### 6. Declare'), prose.indexOf('### 7. Fold'));

  it.each([
    ['direct mode’s live judge step', direct.slice(direct.indexOf('Release the batch once'))],
    ['the dispatch declare step', declareStep],
  ])('%s declares it once over several issues', (_, text) => {
    expect(text).toContain(example);
    expect(text).toMatch(/once,? over every issue it will judge/);
    expect(text).toMatch(/records( verdicts)? only on the issues it was declared over/);
    expect(text).toContain('declares no run of its own');
  });
});
