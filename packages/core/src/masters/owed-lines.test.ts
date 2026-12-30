import { describe, expect, it } from 'vitest';
import { masterWork, owedLine, workDigest } from './owed.js';
import { carriersLine, requestsLine } from './owed-drafts.js';
import { releasesLine } from './owed-release-gate.js';
import type { AgentConfirmOwed } from './ports.js';

/** A project with a run slot free: the admissible line asks for a build (ISS-1297). */
const FREE = { held: 1, inUse: 0 };

// The owed lines for questions an agent owes, confirms an agent reporter owes (owed-confirms.ts), and
// the release holds whose act is the master's (ISS-888).
// @direct-test-of packages/core/src/masters/owed-confirms.ts
// @direct-test-of packages/core/src/masters/owed.ts
// @direct-test-of packages/core/src/masters/owed-release-gate.ts
// @direct-test-of packages/core/src/masters/owed-designs.ts

const none: Parameters<typeof owedLine>[0] = {
  designs: [],
  designApprovals: [],
  revisions: [],
  breakdowns: [],
  triages: [],
  confirms: [],
  comments: [],
  documents: [],
  builderRuns: [],
  releaseNotes: [],
  warnedNotes: [],
  unnamedReleases: [],
  releaseMerges: [],
  releaseApprovals: [],
  releaseActs: [],
  standingActs: [],
  answers: [],
  stewardAsks: [],
  questions: [],
  landedWork: [],
  wedgedWork: [],
  marks: [],
  filings: [],
  recordings: [],
  releaseHolds: [],
  endedRunHolds: [],
  requests: [],
  carriers: [],
  intakeFailures: [],
  reviews: [],
  liveChecks: [],
  contentLanguage: 'en',
};

const dispatched = (owed: Parameters<typeof masterWork>[1]) =>
  masterWork([], owed, 'dispatch', FREE);

// REQ-79 BC-14: outside strict a decision is owed by the master, and no person's Needs you lists
// it, so the pass names each open one with the doors that answer and void it
describe('questionsLine: the questions the master or a peer agent owes', () => {
  const owed = {
    ...none,
    questions: [
      { id: 'q1', on: 'ISS-4' },
      { id: 'q2', on: null },
    ],
  };

  it('names each with the issue it stands on, and the answer and void doors', () => {
    const line = owedLine(owed);
    expect(line).toContain(
      '2 questions are owed by you or a peer agent, not a person (q1 on ISS-4; q2)',
    );
    expect(line).toContain('answer at `forge-runner api questions/<id>/answer -X POST`');
    expect(line).toContain('`forge-runner api questions/<id>/void -X POST`');
  });

  // ISS-1079: the answer door refuses a note on a plain agent question (`QUESTION_NOTE_NOT_TAKEN`)
  // and needs the round, so the nudge names the body the door takes and where the reason goes
  it('names the body the answer door takes, and never tells an agent to send a note it refuses', () => {
    const line = owedLine(owed);
    expect(line).toContain('`{"round":<n>,"optionId":"<id>"}`');
    expect(line).not.toContain('answer with your reason in `note`');
    expect(line).toContain('refused `QUESTION_NOTE_NOT_TAKEN`');
    expect(line).toContain(
      'as a decision on the issue it stands on (`forge-runner api issues/<id>/events -X POST`',
    );
  });

  it('lists a question waiting on a named non-member as theirs, never the master’s to decide', () => {
    const line = owedLine({
      ...none,
      questions: [
        { id: 'q1', on: 'ISS-4' },
        { id: 'q3', on: 'ISS-62', waitsOn: 'thanhnh' },
      ],
    });
    expect(line).toContain('1 question is owed by you or a peer agent, not a person (q1 on ISS-4)');
    expect(line).toContain(
      '1 question waits on a person who is no member of the project, not on you (q3 on ISS-62 waits on thanhnh): it is theirs to answer, never yours to decide',
    );
    expect(line).toContain('`askedOf`');
  });

  it('counts as owed work, so a pass is nudged for it and its digest moves', () => {
    expect(owedLine(none)).not.toContain('owed by you or a peer agent');
    expect(dispatched(owed).owed).toBe(2);
    expect(workDigest([], owed)).not.toBe(workDigest([], none));
  });
});

// REQ-66 BC-8: an agent reporter has no bell, so the master of the project it reported from confirms for it
describe('an agent reporter’s confirm on the owed line', () => {
  it('names an agent reporter’s owed confirm by its key and reporter, at the door of the project the item sits in', () => {
    const forge: AgentConfirmOwed = {
      key: 'FB-230',
      feedbackId: 'f230',
      reporter: 'catalog-fe',
      itemProjectId: 'home',
      home: true,
      reportedFrom: 'p',
      waitEnded: null,
      waitMet: null,
    };
    const own: AgentConfirmOwed = {
      ...forge,
      key: 'FB-4',
      feedbackId: 'f4',
      itemProjectId: 'p',
      home: false,
    };
    const one = owedLine({ ...none, confirms: [forge] });
    expect(one).toContain(
      '1 shipped feedback item an agent of this project reported owes its confirm (FB-230 from catalog-fe, `forge-runner api forge/feedback/FB-230/verify -X POST`)',
    );
    expect(one).toContain('evidence');
    expect(owedLine({ ...none, confirms: [forge, own] })).toContain(
      'owe their confirm (FB-230 from catalog-fe, `forge-runner api forge/feedback/FB-230/verify -X POST`; FB-4 from catalog-fe, `forge-runner api projects/p/feedback/FB-4/verify -X POST`)',
    );
    expect(one).toContain('confirm it for that agent');
  });

  it('names an item again once its wait ended, saying how, and the wait door to set one (ISS-902)', () => {
    const base: AgentConfirmOwed = {
      key: 'FB-470',
      feedbackId: 'f470',
      reporter: 'agenfold-chat',
      itemProjectId: 'home',
      home: true,
      reportedFrom: 'p',
      waitEnded: 'lapsed',
      waitMet: null,
    };
    const line = owedLine({
      ...none,
      confirms: [base, { ...base, key: 'FB-472', waitEnded: 'met' }],
    });
    expect(line).toContain(
      'FB-470 from agenfold-chat, its wait ended: its date passed, `forge-runner api forge/feedback/FB-470/verify -X POST`',
    );
    expect(line).toContain('FB-472 from agenfold-chat, its wait ended: the room message came');
    expect(owedLine({ ...none, confirms: [{ ...base, waitEnded: 'withdrawn' }] })).toContain(
      'FB-470 from agenfold-chat, its wait ended: the fix was reopened',
    );
    expect(line).toContain('`/confirm-wait`');
    expect(line).toContain('"reason":"<why it waits>"');
  });

  it('names the room message that ended a wait: which, where, by whom, when, and its words as data (ISS-1038)', () => {
    const met: AgentConfirmOwed = {
      key: 'FB-4',
      feedbackId: 'f4',
      reporter: 'sidpeak-chat',
      itemProjectId: 'p',
      home: false,
      reportedFrom: 'p',
      waitEnded: 'met',
      waitMet: {
        message: 'm-77',
        rid: 'GRP1',
        thread: 't-4',
        author: 'tuyen',
        at: '2026-11-06T08:30:00.000Z',
        text: 'it works now, thanks',
      },
    };
    const line = owedLine({ ...none, confirms: [met] });
    expect(line).toContain(
      'FB-4 from sidpeak-chat, its wait ended: @tuyen wrote message m-77 in thread t-4 of group GRP1 at 2026-11-06T08:30:00.000Z: ',
    );
    expect(line).toContain('it works now, thanks');
    expect(line).toContain('source="room message by @tuyen"');
    expect(line).not.toContain('the room message came');
  });

  it('names the reporter, never a refused command, for an item in a project that is no door of the master’s (ISS-880)', () => {
    const elsewhere: AgentConfirmOwed = {
      key: 'FB-9',
      feedbackId: 'f9',
      reporter: 'catalog-fe',
      itemProjectId: 'q',
      home: false,
      reportedFrom: 'p',
      waitEnded: null,
      waitMet: null,
    };
    const line = owedLine({ ...none, confirms: [elsewhere] });
    expect(line).toContain('FB-9 from catalog-fe, which only catalog-fe settles');
    expect(line).not.toContain('projects/q/feedback/FB-9/verify');
  });
});

// ISS-888: a hold that names the agent's act and is never read is how six landed issues waited at the
// release gate for days; the pass names every such hold with the command that settles it
describe('releaseHoldsLine: the release holds whose act is the master’s', () => {
  const shippedIn = {
    issueId: 'i879',
    key: 'ISS-879',
    code: 'RELEASE_SHIPPED_IN_OWED',
    waitingFor: "the issue's agent to record which release shipped it (0.4.0-dev.430)",
  };
  const criteria = {
    issueId: 'i12',
    key: 'ISS-12',
    code: 'RELEASE_CRITERIA_UNEARNED',
    waitingFor: 'a verdict on each criterion named at the running deployment',
  };
  const owed = { ...none, releaseHolds: [shippedIn, criteria] };

  it('offers no move out of awaiting_release for a closed issue, naming its no-release record (FB-1424)', () => {
    const closed = { ...criteria, issueId: 'i90', key: 'ISS-90', closed: true };
    const line = owedLine({ ...none, releaseHolds: [closed] });
    expect(line).not.toContain('move the issue out of `awaiting_release`');
    expect(line).toContain('ISS-90 is closed, so no move takes it off the gate');
    expect(line).toContain('`"version":null`');
    const both = owedLine({ ...none, releaseHolds: [criteria, closed] });
    expect(both).toContain('move the issue out of `awaiting_release` if it is not to ship');
    expect(both).toContain('ISS-90 is closed');
  });

  it('names a shipped-in hold with the record that settles it', () => {
    const line = owedLine({ ...none, releaseHolds: [shippedIn] });
    expect(line).toContain(
      "1 issue waits at the release gate on the record of the release that shipped it, which you owe (ISS-879 i879: RELEASE_SHIPPED_IN_OWED, waiting for the issue's agent to record which release shipped it (0.4.0-dev.430))",
    );
    expect(line).toContain(
      `\`forge-runner api projects/<projectId>/shipped-in-records -X POST -d '{"issueId":"<id>","version":"<the shipped release holding it>","evidence":"<the git command and its answer>"}'\``,
    );
    expect(line).not.toContain('a hold whose act is yours');
  });

  it('names any other hold the agent owes, with the read that names its act', () => {
    const line = owedLine({ ...none, releaseHolds: [criteria] });
    expect(line).toContain(
      '1 issue waits at the release gate on a hold whose act is yours (ISS-12 i12: RELEASE_CRITERIA_UNEARNED',
    );
    expect(line).toContain('`forge-runner api issues/<id>`, its `releaseHold.reason`');
    expect(line).not.toContain('shipped-in-records');
  });

  it('counts as owed work, so a pass is nudged for it and its digest moves with the hold', () => {
    expect(owedLine(none)).not.toContain('release gate');
    expect(dispatched(owed).owed).toBe(2);
    expect(workDigest([], owed)).not.toBe(workDigest([], none));
    const recoded = {
      ...none,
      releaseHolds: [{ ...criteria, code: 'NO_RELEASE_GATE' }, shippedIn],
    };
    expect(workDigest([], recoded)).not.toBe(workDigest([], owed));
  });
});

describe('the ended release runs still claiming gate issues (ISS-961)', () => {
  const abort = {
    runId: 'run-0122',
    version: '0.122.0',
    runStatus: 'failed',
    issues: [
      { issueId: 'i137', key: 'ISS-137' },
      { issueId: 'i139', key: 'ISS-139' },
    ],
    act: 'abort' as const,
    shippedIn: null,
    sentence: 'ISS-137, ISS-139 are waiting at the release gate still claimed by release 0.122.0.',
  };
  const sweep = { ...abort, runId: 'run-0120', act: 'sweep' as const, sentence: 'swept soon.' };

  it("names each run owing its abort, with its own sentence, as the master's act", () => {
    const line = owedLine({ ...none, endedRunHolds: [abort] });
    expect(line).toContain(
      '1 release run that ended still claims issues at the release gate and owes its abort, which you owe; no cut is taken until then: ISS-137, ISS-139 are waiting',
    );
  });

  it('names a claim the sweep lets go of without asking an abort', () => {
    const line = owedLine({ ...none, endedRunHolds: [sweep] });
    expect(line).toContain('swept soon.');
    expect(line).not.toContain('owes its abort');
  });

  it('counts as owed work, and the digest moves when the act or the issues do', () => {
    expect(dispatched({ ...none, endedRunHolds: [abort] }).owed).toBe(1);
    const digest = workDigest([], { ...none, endedRunHolds: [abort] });
    expect(digest).not.toBe(workDigest([], none));
    expect(workDigest([], { ...none, endedRunHolds: [{ ...abort, act: 'sweep' }] })).not.toBe(
      digest,
    );
  });
});

describe('the triages the master owes', () => {
  // ISS-1132: a feedback_triage suggestion proposed where the policy gives triage to the master is
  // the master's own work item, so its line names the suggestion to accept or reject, not a route
  it('names a proposed triage as the master’s to accept or reject, apart from a fresh triage', () => {
    const line = owedLine({
      ...none,
      triages: [{ key: 'FB-2' }, { key: 'FB-7', proposed: 'sg-1' }],
    });
    expect(line).toContain('1 feedback item owes a triage (FB-2)');
    expect(line).toContain(
      '1 feedback item carries a proposed triage that is yours to decide (FB-7 suggestion sg-1)',
    );
    expect(line).toContain('suggestions/<id>/accept -X POST');
    const plain = workDigest([], { ...none, triages: [{ key: 'FB-7' }] });
    expect(workDigest([], { ...none, triages: [{ key: 'FB-7', proposed: 'sg-1' }] })).not.toBe(
      plain,
    );
  });
});

// ISS-1158 (FB-586): a proposal the master decides is named with its door, and moves the digest
describe('approvalsLine: the proposed designs the master decides', () => {
  const owed = {
    ...none,
    designApprovals: [{ workflowId: 'w9', flow: 'support-group', revision: 4 }],
  };

  it('names each with its revision, workflow, door and checklist, and counts it', () => {
    const line = owedLine(owed);
    expect(line).toContain(
      '1 proposed design waits on your approval (support-group r4, workflow w9)',
    );
    expect(line).toContain('workflows/<workflowId>/design/decision -X POST');
    expect(line).toContain(
      'workflow approval checklist `forge-runner api guides/workflow-design.md`',
    );
    expect(line).not.toContain('returned design');
    expect(dispatched(owed).owed).toBe(1);
    expect(workDigest([], owed)).not.toBe(workDigest([], none));
    expect(owedLine(none)).not.toContain('proposed design');
  });
});

// ISS-1691: a master that holds an issue for "no browser" is told the box is the browser, in the line that offers the hold.
describe('wedgedWorkLine: the hold it offers is not for a missing browser (ISS-1691)', () => {
  it('says Forge Box is the browser for any screen check', () => {
    const line = owedLine({
      ...none,
      wedgedWork: [{ issueId: 'i1', key: 'ISS-9', since: '2026-12-09' }],
    });
    expect(line).toContain('"no browser" is no why: a box is the browser');
  });
});

describe('the draft-issue lines: a draft under a person’s hold is left at draft (ISS-2283 c31, c32)', () => {
  const HELD =
    "Where a draft's record names a person's hold or open question, leave it at draft with a comment saying what ends the hold.";

  it('names that third act on the triaged-feedback line and on the person-filed one, in the same words', () => {
    const carried = carriersLine([{ key: 'ISS-1' }]);
    const filed = requestsLine([{ kind: 'issue', key: 'ISS-2' }]);
    for (const line of [carried, filed]) expect(line).toContain(HELD);
  });
});

describe('the release-approval line: the evidence names an environment only where one is declared (ISS-2283 c15-c18)', () => {
  const asked = (namesNoEnvironment: boolean) =>
    releasesLine([], [{ runId: 'r1', version: '1.2.0', namesNoEnvironment }], []);

  it('sends no environment for a project with none before production, and says so', () => {
    expect(asked(true)).toContain('names no environment');
    expect(asked(true)).not.toContain('"environment"');
  });
  it('still tells a project that declares one to name the one read on', () => {
    expect(asked(false)).toContain('"environment":"<the environment before production');
  });
  it('states the cap on the reading', () => {
    for (const line of [asked(true), asked(false)])
      expect(line).toContain('at most 500 characters');
  });
});
