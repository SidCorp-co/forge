import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { createTestIssue, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';

// @direct-test-of packages/core/src/db/schema-workflows.ts
// @direct-test-of packages/core/src/support/workflow-act.ts
// @direct-test-of packages/core/src/support/workflow-cards.ts
// @direct-test-of packages/core/src/support/workflow-routes.ts
// @direct-test-of packages/core/src/workflows/agent-door.ts
// @direct-test-of packages/core/src/workflows/design-log.ts
// @direct-test-of packages/contracts/src/support-workflow.ts
//
// ISS-1545 (REQ-116 BC-1 to BC-3): the room agent reads and edits its project's workflow designs with
// its own acts, and every edit is a revision of the design with who wrote it, when, why and what it
// changed, from what to what. A planted edit shows in the log with its diff and reason; with the log
// read gone, or the reason or the diff not kept, this goes red naming which.

const w = new AgentWorld();
const FLOW = 'post-discharge';
// biome-ignore lint/suspicious/noExplicitAny: a reply document read by path
type Doc = Record<string, any>;

const design = (): Doc => {
  const d = JSON.parse(
    readFileSync(
      new URL('../fixtures/workflows/post-discharge.design.json', import.meta.url),
      'utf8',
    ),
  );
  d.project = w.projectId;
  d.flow = FLOW;
  return d;
};

beforeAll(async () => {
  await w.openAgent();
  const { createWorkflow, proposeDesign } = await import('../../src/workflows/index.js');
  const writer = { userId: w.ownerId, agency: 'human' as const };
  const made = await createWorkflow({
    projectId: w.projectId,
    writer,
    baseRevision: null,
    raw: design(),
  });
  if (!made.ok) throw new Error(`seeding the design: ${JSON.stringify(made.refusals)}`);
  const proposed = await proposeDesign({
    projectId: w.projectId,
    id: made.row.id,
    writer,
    revision: made.row.revision,
  });
  if (!proposed.ok) throw new Error(`proposing the design: ${JSON.stringify(proposed.refusals)}`);
}, 120_000);

afterAll(() => w.stop());

const revisions = () =>
  rows<{ revision: number; change_reason: string | null }>(
    sql`SELECT d.revision, d.change_reason FROM project_workflow_designs d
          JOIN project_workflows p ON p.id = d.workflow_id
         WHERE p.project_id = ${w.projectId}::uuid AND p.flow = ${FLOW} ORDER BY d.revision`,
  );

const approvedRevisionOf = async () =>
  (
    await rows<{ id: string; approved_revision: number | null; design_status: string | null }>(
      sql`SELECT id, approved_revision, design_status FROM project_workflows
           WHERE project_id = ${w.projectId}::uuid AND flow = ${FLOW}`,
    )
  )[0] as { id: string; approved_revision: number | null; design_status: string | null };

describe('a room agent reads and edits a workflow design, and the edit is in the log', () => {
  it('lists the designs and reads one with its log, which holds the revision proposed first', async () => {
    let list: Doc = {};
    let one: Doc = {};
    await w.hear(
      () => w.stand.say(w.stand.alice, '@babo how does the post-discharge flow work?'),
      async (_t, act, message) => {
        const { thread } = message();
        list = await act({ action: 'workflow', rid: w.stand.rid });
        one = await act({ action: 'workflow', flow: FLOW, rid: w.stand.rid });
        await act({ action: 'silent', thread, message: message().message, reason: 'test' });
      },
    );
    expect(list.isError, JSON.stringify(list)).toBe(false);
    expect((list.designs as Doc[]).map((d) => d.flow)).toContain(FLOW);
    expect(one).toMatchObject({ flow: FLOW, revision: 1, status: 'proposed' });
    expect(one.document.steps.length).toBeGreaterThan(2);
    expect(one.log).toHaveLength(1);
    expect(one.log[0]).toMatchObject({ revision: 1, from: null, why: null });
  });

  it('edits a step in the same case, with no propose, and the log names who, when, why and from what to what', async () => {
    let edit: Doc = {};
    let log: Doc = {};
    await w.hear(
      () =>
        w.stand.say(
          w.stand.alice,
          '@babo a high-risk discharge needs follow-up within 24 hours, not 48',
        ),
      async (_t, act, message) => {
        const { thread } = message();
        const read = await act({ action: 'workflow', flow: FLOW, rid: w.stand.rid });
        const document = structuredClone(read.document as Doc);
        const step = document.steps.find((s: Doc) => s.id === 'followup-rule');
        step.does = 'A high-risk discharge needs follow-up within 24 hours.';
        edit = await act({
          action: 'workflow_edit',
          thread,
          flow: FLOW,
          baseRevision: read.revision,
          document,
          why: 'The room decided a high-risk discharge is followed up in 24 hours.',
        });
        log = await act({ action: 'workflow', flow: FLOW, rid: w.stand.rid });
        await act({ action: 'silent', thread, message: message().message, reason: 'test' });
      },
    );
    expect(edit.isError, JSON.stringify(edit)).toBe(false);
    // live at once (REQ-116, ISS-1546): approved at the revision it drew, never left to an approver
    expect(edit).toMatchObject({
      changed: true,
      revision: 2,
      status: 'approved',
      approvedRevision: 2,
      unlogged: null,
    });
    const entry = (log.log as Doc[])[0] as Doc;
    expect(entry, 'the newest log entry').toMatchObject({
      revision: 2,
      from: 1,
      why: 'The room decided a high-risk discharge is followed up in 24 hours.',
    });
    expect(entry.by.kind).toBe('agent');
    expect(entry.decision).toBe('approve');
    expect(Number.isNaN(Date.parse(entry.at))).toBe(false);
    expect(entry.change.steps.changed).toEqual([
      expect.objectContaining({
        id: 'followup-rule',
        fields: [
          {
            field: 'does',
            from: 'A high-risk discharge needs follow-up within 48 hours.',
            to: 'A high-risk discharge needs follow-up within 24 hours.',
          },
        ],
      }),
    ]);
    expect(entry.change.steps.added).toEqual([]);
    expect((await revisions()).map((r) => r.revision)).toEqual([1, 2]);
    expect((await revisions())[1]?.change_reason).toContain('24 hours');
  });

  it('refuses a design that moved since it was read, by name, and writes nothing (negative)', async () => {
    let out: Doc = {};
    await w.hear(
      () => w.stand.say(w.stand.alice, '@babo and one more change to that flow'),
      async (_t, act, message) => {
        const { thread } = message();
        const read = await act({ action: 'workflow', flow: FLOW, rid: w.stand.rid });
        out = await act({
          action: 'workflow_edit',
          thread,
          flow: FLOW,
          baseRevision: (read.revision as number) - 1,
          document: read.document,
          why: 'stale on purpose',
        });
        await act({ action: 'silent', thread, message: message().message, reason: 'test' });
      },
    );
    expect(code(out)).toBe('STALE_BASE');
    expect((await revisions()).map((r) => r.revision)).toEqual([1, 2]);
  });

  it('refuses a flow the project does not draw, and says what it does draw (boundary)', async () => {
    let out: Doc = {};
    await w.hear(
      () => w.stand.say(w.stand.alice, '@babo change the checkout flow'),
      async (_t, act, message) => {
        const { thread } = message();
        out = await act({
          action: 'workflow_edit',
          thread,
          flow: 'checkout',
          baseRevision: 1,
          document: design(),
          why: 'no such flow',
        });
        await act({ action: 'silent', thread, message: message().message, reason: 'test' });
      },
    );
    expect(code(out)).toBe('SUPPORT_REFUSED');
    expect(JSON.stringify(out)).toContain('workflow {}');
  });

  it('keeps no entry for a change that leaves the design as it was, and says so (edge)', async () => {
    let out: Doc = {};
    await w.hear(
      () => w.stand.say(w.stand.alice, '@babo write that same flow again'),
      async (_t, act, message) => {
        const { thread } = message();
        const read = await act({ action: 'workflow', flow: FLOW, rid: w.stand.rid });
        out = await act({
          action: 'workflow_edit',
          thread,
          flow: FLOW,
          baseRevision: read.revision,
          document: read.document,
          why: 'nothing changes',
        });
        await act({ action: 'silent', thread, message: message().message, reason: 'test' });
      },
    );
    expect(out).toMatchObject({ changed: false, entry: null });
    expect(String(out.unlogged)).toContain('nothing was written');
    expect((await revisions()).map((r) => r.revision)).toEqual([1, 2]);
  });
});

describe("a room agent's edit is live, a person's is reviewed", () => {
  it("hands a build run the room agent's edit at once, and a person's edit still goes to review", async () => {
    const { linkBuild } = await import('../../src/workflows/store.js');
    const { givenAtDispatch } = await import('../../src/devices/dispatch-given.js');
    const { updateWorkflow, readDesignForAgent } = await import('../../src/workflows/index.js');
    const { db } = await import('../../src/db/client.js');
    const wf = await approvedRevisionOf();
    expect(wf.design_status).toBe('approved');
    const issue = await createTestIssue(w.projectId, w.ownerId, 9101, {
      status: 'open',
      createdAt: new Date(),
    });
    await db.transaction((tx) =>
      linkBuild(tx, {
        issueId: issue.id,
        workflowId: wf.id,
        projectId: w.projectId,
        userId: w.ownerId,
      }),
    );
    // the room agent's revision 2 is what a build is given: red before ISS-1546's fix (revision null)
    const given = await givenAtDispatch(db, w.projectId, [9101]);
    expect(JSON.stringify(given)).toContain(`"approvedRevision":${wf.approved_revision}`);
    expect(wf.approved_revision).toBe(2);
    // a person's write to the approved design is proposed again: the review is theirs, not widened
    const read = await readDesignForAgent(w.projectId, FLOW);
    const document = structuredClone(read?.document as Doc);
    document.steps.find((s: Doc) => s.id === 'followup-rule').does =
      'A high-risk discharge needs follow-up within 12 hours.';
    const out = await updateWorkflow({
      projectId: w.projectId,
      id: wf.id,
      writer: { userId: w.ownerId, agency: 'human' },
      baseRevision: read?.revision ?? null,
      raw: document,
    });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(await approvedRevisionOf()).toMatchObject({
      design_status: 'proposed',
      approved_revision: 2,
    });
  });
});
