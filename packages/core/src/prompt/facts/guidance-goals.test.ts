// ISS-861 (owner, 2026-11-01): the prompts a run, a step and a chat are handed state goals and the
// kernel, never a ritual. Each cut ritual is pinned absent here, so its return goes red by name; the
// kernel each one sat beside is pinned present, so a cut that took the kernel with it goes red too.

import { describe, expect, it } from 'vitest';
import { guideAsRead } from '../../../tests/helpers/room-agent-guide.fixture.js';
import { ABOUT_WORDS } from '../../steward/lessons-classify.js';
import { driveRulesText } from './drive-rules.js';
import { issueDoorCards } from './issue-doors.js';
import { operatingAffordancesText, renderFact } from './registry.js';

const PIPELINE_RULES = (await renderFact('pipeline-rules')) ?? '';
const STEP_HANDOFF = (await renderFact('handoff', { stage: 'code' })) ?? '';
const DRIVE_RULES_TEXT = await driveRulesText();
const OPERATING_AFFORDANCES_TEXT = await operatingAffordancesText();
const flat = (text: string) => text.replace(/\s+/g, ' ');

describe('a step and a drive run are handed no output ritual', () => {
  it.each([
    ['pipeline rules', PIPELINE_RULES],
    ['drive rules', DRIVE_RULES_TEXT],
  ])('%s carry no zero-narration rule and no closing status line', (_who, text) => {
    expect(text).not.toContain('Zero narration');
    expect(text).not.toContain('No explanations between edits');
    expect(text).not.toContain('Never repeat file contents');
    expect(text).not.toContain('One-line status at the end');
    expect(text).not.toContain('## Output Rules');
    expect(text).toContain('Nobody reads this terminal');
  });

  it('a step is not told to reply DONE, and still learns the status move is what advances it', () => {
    expect(STEP_HANDOFF).not.toContain('DONE');
    expect(PIPELINE_RULES).not.toContain('The FINAL action of every step MUST be a status move');
    expect(PIPELINE_RULES).toContain('The status move is what advances the pipeline');
  });

  it('a step keeps no sessionContext merge and no churn entry', () => {
    expect(PIPELINE_RULES).not.toContain('## Session Context');
    expect(PIPELINE_RULES).not.toContain('Cap arrays at 20');
    expect(PIPELINE_RULES).not.toContain('churn');
    expect(PIPELINE_RULES).not.toContain('sessionCount');
  });

  it('keeps the kernel the rituals sat beside: the park fields, the shipped close and the verified mark', () => {
    // the close's refusals are the orientation table's, the transition and merge cards' rows
    for (const kernel of ['CLOSE_CRITERION_UNPLACED', 'CLOSE_REQUIRES_SHIPPED']) {
      expect(PIPELINE_RULES).toContain(kernel);
    }
  });

  // ISS-1251: how to park, stamp and wait on a blocker is the cards' text, rendered into both rules,
  // so a refusal or field a card teaches (WAITING_KIND_REQUIRED, `liveReading`) reaches the rules
  // from its card and from nowhere else
  it.each([
    ['pipeline rules', PIPELINE_RULES],
    ['drive rules', DRIVE_RULES_TEXT],
  ])('%s carry the issue doors as their cards say them, and no copy of a card', (_who, text) => {
    for (const card of issueDoorCards()) {
      expect(text).toContain(`- \`${card.id}\`: ${card.purpose}`);
      for (const line of card.practice) expect(text).toContain(`  - ${line}`);
    }
    for (const copy of [
      '`needs_info` is ANSWERED, not commented back to life',
      'Verify a merge before you claim it',
      'A blocker releases its dependents by reaching',
      'A blocker releases you by its STATUS',
    ]) {
      expect(text).not.toContain(copy);
    }
  });

  // ISS-1017: whether work is done is the agent's call, so no refusal for missing evidence is taught
  it('teaches no refusal core no longer makes for a mark', () => {
    for (const text of [PIPELINE_RULES, DRIVE_RULES_TEXT]) {
      for (const gone of [
        'LANDING_REQUIRED',
        'NO_WORK_EVIDENCE',
        'LANDING_NOT_THIS_SHAPE',
        'TARGET_REQUIRED',
      ]) {
        expect(text).not.toContain(gone);
      }
      expect(text).not.toContain('CALLER-ASSERTED — nothing server-side checks git');
    }
  });
});

describe('a drive run recalls by judgement and builds its issue whole', () => {
  // ISS-1254 (owner, 2026-11-16): a pattern-level rule belongs in the code standard, not in memory
  it.each([
    ['drive rules', DRIVE_RULES_TEXT],
    ['pipeline rules', PIPELINE_RULES],
    ['the lesson classifier', ABOUT_WORDS],
  ])('%s hold how builders share code as a code-standard rule, never a memory', (_who, text) => {
    expect(flat(text)).toMatch(
      /How builders share code \(.*\) is (a code-standard rule, a gate, a default or a tool, never a memory|`app`: a code-standard rule a gate, a default or a tool holds)/i,
    );
  });

  it('is not told to recall every time the work turns', () => {
    expect(DRIVE_RULES_TEXT).not.toContain('every time the work turns to a new area');
    expect(DRIVE_RULES_TEXT).toContain('before you design');
  });

  // ISS-1057 (owner direction, 2026-11-07): an issue is one verifiable outcome, built whole and never
  // split across releases; a part is an issue of its own only for priority, handoff or tracking
  it('builds its issue whole as one outcome and never splits it across releases', () => {
    const rules = flat(DRIVE_RULES_TEXT);
    expect(rules).not.toContain('it stays inside this session');
    expect(rules).not.toContain('Splitting is your judgement');
    expect(rules).not.toContain('Where a part genuinely ships separately');
    expect(rules).not.toContain('Work that turns out to be a different deliverable');
    expect(rules).toContain('**An issue is one verifiable outcome, built whole.**');
    expect(rules).toContain('one issue is never split across releases');
    expect(rules).toContain(
      'a part becomes an issue of its own only for priority, a handoff or independent tracking',
    );
    expect(rules).toContain('go on with the part that does not depend on it');
  });

  // ISS-1057: the fix does what bounds its impact or proves it; standalone cleanup is debt for Audit
  it('fixes what the fix needs, records a standalone defect as debt, and never cleans inside the fix', () => {
    const rules = flat(DRIVE_RULES_TEXT);
    expect(rules).not.toContain('Do not file it as a new issue either');
    expect(rules).not.toContain(
      'Where it is in reach, fixing it in this issue is usually cheapest',
    );
    expect(rules).toContain(
      'Where your fix needs it — to bound its impact or to prove itself — fix it',
    );
    expect(rules).toContain(
      'Where it stands alone, record it as debt for the Audit with its evidence (`projects/<projectId>/debts -X POST`)',
    );
    expect(rules).toContain(
      'recorded there it is discharged, mentioned only in a comment it is not',
    );
    expect(rules).toContain(
      'Cleanup that can stand alone is recorded as debt for the Audit, never done inside the fix',
    );
  });
});

describe('the orientation affordances are judgement guidance, with the refusals core holds', () => {
  it('names no red-flag list and no "never file" absolute', () => {
    expect(OPERATING_AFFORDANCES_TEXT).not.toContain('red flag');
    expect(OPERATING_AFFORDANCES_TEXT).not.toContain('Forge red flags');
    expect(OPERATING_AFFORDANCES_TEXT).not.toContain('that is not one of the options');
    expect(OPERATING_AFFORDANCES_TEXT).not.toContain('never filed');
    expect(OPERATING_AFFORDANCES_TEXT).not.toContain('Pre-filling');
  });

  it('keeps every kernel refusal the table taught', () => {
    for (const kernel of [
      'CONFIG_WRITE_SHAPE',
      'CLOSE_CRITERION_UNPLACED',
      'DESIGN_NOT_DELIVERED',
      'RELEASE_ALL_DESIGN_ONLY',
      'A stale revision is refused by name',
      'Only a `blocks` edge gates dispatch',
    ]) {
      expect(OPERATING_AFFORDANCES_TEXT).toContain(kernel);
    }
  });

  it('the issue guides route a residual to an owner, an issue of its own among them', () => {
    const issue = flat(guideAsRead('what-is-an-issue')?.body ?? '');
    expect(issue).not.toContain('Filing a NEW issue is not on that list');
    expect(issue).toContain('It is separate work');
    const setup = guideAsRead('agent-setup')?.body ?? '';
    expect(setup).not.toContain('### Red flags');
    expect(setup).not.toContain('plan-by-hand');
  });
});

// ISS-984 (owner, 2026-11-05): masters filed their own findings straight into Delivery, features
// among them, because "fix it now or file it" read as "file a draft issue". ISS-1057 (2026-11-07):
// a standalone technical defect is debt for Audit, an issue of its own only for priority, handoff or
// tracking, and the fix carries only what it needs. The texts draw each place, with examples.
describe('the texts an agent reads give each finding its place', () => {
  const issue = flat(guideAsRead('what-is-an-issue')?.body ?? '');
  const affordances = flat(OPERATING_AFFORDANCES_TEXT);

  it('the orientation table routes a product finding to Feedback, a standalone defect to the debt ledger, and a needed one into the fix', () => {
    for (const row of [
      '| A product finding: it adds an expectation no requirement holds (a feature you noticed)',
      'Feedback, `projects/<id>/feedback -X POST`',
      'a feature never starts as an issue an agent filed',
      '| A technical defect of your own that stands alone:',
      '(a missing index, an untyped route)',
      'debt for the Audit, `projects/<id>/debts -X POST` with its evidence',
      'only for priority, a handoff or independent tracking',
      'cleanup done inside the fix; a defect only mentioned in a comment',
      '| A defect your fix needs, to bound its impact or prove itself | fix it there, and say so under `Extra fixes:`',
      // ISS-1248 (epod L-25, L-30): confirm a missing capability, then one change request per capability
      '| A capability the product lacks, met mid-task',
      'confirm the need first (the task needs it and nothing that exists does it)',
      'one request per capability to the project that builds it, a change request (`channel.draft`) under a contract the two share, else a handoff (`projects/<id>/channel/handoffs`, `<id>` your own project; the receiving project’s id is read at `GET /api/projects/<id>/ecosystems`, `memberships[].peers[].project.id`), naming each interface missing it (admin, MCP, CLI), or the CLI alone where only the CLI lacks it',
      // ISS-1409 (FB-818): a change request needs a contract; a finding outside every contract is a handoff
      'in another project’s part, a finding goes as a handoff (`projects/<id>/channel/handoffs`, `<id>` your own project; the receiving project’s id is read at `GET /api/projects/<id>/ecosystems`, `memberships[].peers[].project.id`) and a part to build under a contract the two share as a change request (`channel.draft`)',
      'a workaround around the product (a raw API call, an outside rule) before the need is confirmed and requested',
    ]) {
      expect(affordances).toContain(row);
    }
    expect(affordances).not.toContain('`needs_info`, or an issue of its own |');
    expect(affordances).not.toContain('| A defect inside the issue you are working | fix it there');
    expect(affordances).not.toContain("| its module's technical backlog: an issue with its kind");
  });

  it('what-is-an-issue makes an issue one outcome and gives each finding its place, with an example', () => {
    for (const place of [
      'An issue is **one verifiable outcome**',
      'A separate issue is filed only for one of three reasons: **priority**',
      '### Where what you find goes',
      'does it add an expectation no requirement holds yet?',
      '| **Product** |',
      'a filter the export screen lacks, which you would add: Feedback of kind `idea`, never an issue you file',
      '| **Inside your fix** | a defect your fix needs, to bound its own impact or to prove itself |',
      '| **Debt for Audit** |',
      'a list query with no index on its filter column',
      'Never done inside the fix',
      '| **An issue of its own** |',
      'declared under `Extra fixes:`',
      '**A feature never starts as an issue an agent filed.** Core refuses',
    ]) {
      expect(issue).toContain(place);
    }
    expect(issue).not.toContain('### Two lanes for what you find');
    expect(issue).not.toContain(
      '| **Inside your issue** | a defect in what the issue you are working already touches',
    );
    expect(issue).not.toContain('usually cheapest to fix it');
  });

  it('what-is-an-issue says how a standalone defect is recorded and when a technical issue is filed', () => {
    expect(issue).toContain('#### Recording a standalone defect as debt');
    expect(issue).toContain('`POST /api/projects/:id/debts`');
    expect(issue).toContain(
      'A defect recorded there is discharged; one only mentioned in a comment is not.',
    );
    expect(issue).toContain('#### Filing a technical issue of its own');
    expect(issue).toContain('Only for priority, handoff or independent tracking');
    expect(issue).toContain('one of `bug`, `security`, `performance`, `debt` or `contract`');
    expect(issue).toContain('[{ "labelId": "<module name>", "isPrimary": true }]');
    expect(issue).toContain('`Found in: <the issue or run you were working> — <evidence');
    expect(issue).toContain('Nothing else is asked: no requirement, no Feedback.');
    expect(issue).not.toContain('#### Filing a technical item today');
  });

  it('a residual goes to the fix, the debt ledger or its place, never a bare draft', () => {
    expect(issue).not.toContain(
      'an issue of its own that passes the four gates, with someone who will pick it up',
    );
    expect(issue).toContain(
      '**Your fix needs it**, to bound its impact or to prove itself → fix it',
    );
    expect(issue).toContain('**It stands alone** → debt for the Audit');
    expect(issue).toContain('**It is separate work** → its place, above');
    expect(issue).toContain('Never a bare `draft` with no module, kind or evidence.');
  });

  it('the other issue guides point a finding to its place', () => {
    expect(flat(guideAsRead('writing-an-issue')?.body ?? '')).toContain(
      '**A technical backlog item is the first shape** — filed only for priority, handoff or independent tracking',
    );
    expect(flat(guideAsRead('writing-an-issue')?.body ?? '')).toContain('**Write one outcome.**');
    expect(flat(guideAsRead('pipeline-and-issue-lifecycle')?.body ?? '')).toContain(
      "An agent's own finding goes to its place first",
    );
    expect(flat(guideAsRead('issue-flow')?.body ?? '')).toContain(
      'Separate work goes to its place',
    );
    expect(flat(DRIVE_RULES_TEXT)).toContain(
      'a product finding (it adds an expectation no requirement holds) to Feedback',
    );
  });
});
