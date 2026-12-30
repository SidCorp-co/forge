/**
 * FB-1291 (ISS-2276 c71): a move to `dropped` of the only live issue carrying an agreed requirement
 * is refused by name, naming the requirement and the three ways on; a drop that strands nothing, or
 * whose requirement holds a recorded decision or a verdict on each BC, goes through. Against real
 * Postgres, through the transition door an agent calls.
 *
 * @direct-test-of packages/core/src/issues/drop-strand-guard.ts
 */

import { sql } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api } from '../helpers/api.js';
import { testEnv } from '../helpers/ecosystem-world.js';
import { createTestIssue, rows } from '../helpers/factories.js';
import { agreedRequirement } from '../helpers/landed-requirement.js';
import { ok, seedLandedWorld, world } from '../helpers/landed-world.js';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
}, 120_000);

let req: string;
let requirementId: string;

beforeEach(async () => {
  await seedLandedWorld();
  req = await agreedRequirement(['One command builds the local test databases']);
  const [row] = await rows<{ id: string }>(
    sql`SELECT id FROM requirements WHERE project_id = ${world.projectId} AND req_seq = ${Number(req.slice(4))}`,
  );
  requirementId = row?.id ?? '';
});

const carrier = async (seq: number, status = 'open') =>
  (
    await createTestIssue(world.projectId, world.ownerId, seq, {
      status,
      createdAt: new Date(),
      requirementId,
    })
  ).id;

const drop = (id: string) =>
  api(world.token, 'POST', `/api/issues/${id}/transition`, {
    toStatus: 'dropped',
    reason: 'Folded into another issue.',
  });

const statusOf = async (id: string) =>
  (await rows<{ status: string }>(sql`SELECT status FROM issues WHERE id = ${id}`))[0]?.status;

describe("a drop of an agreed requirement's only carrier (FB-1291)", () => {
  it('is refused naming the requirement and each way on, and the issue stays where it stood', async () => {
    const only = await carrier(1);
    const res = await drop(only);
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    const refusal = (res.body as { error: { code: string; refusals: { detail: string }[] } }).error;
    expect(refusal.code).toBe('DROP_STRANDS_REQUIREMENT');
    const detail = refusal.refusals[0]?.detail ?? '';
    expect(detail).toContain(req);
    expect(detail).toContain(`/requirements/${req}/issues`);
    expect(detail).toContain(`/requirements/${req}/comments`);
    expect(detail).toContain(`/requirements/${req}/verdicts`);
    expect(await statusOf(only)).toBe('open');
  });

  it('goes through once a decision is recorded at the requirement', async () => {
    const only = await carrier(1, 'on_hold');
    expect((await drop(only)).status).toBe(422);
    await ok(
      api(world.token, 'POST', `/api/projects/${world.projectId}/requirements/${req}/comments`, {
        intent: 'decision',
        decision: {
          decision: 'The requirement stands with no carrier until the next planning round.',
          reason: 'Its only issue was folded into an umbrella that carries another requirement.',
        },
      }),
    );
    const res = await drop(only);
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    expect(await statusOf(only)).toBe('dropped');
  });

  it('goes through where another live issue still carries the requirement', async () => {
    const one = await carrier(1);
    await carrier(2, 'in_progress');
    const res = await drop(one);
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  });

  it('is refused where the other carrier is itself dropped', async () => {
    const one = await carrier(1);
    await carrier(2, 'dropped');
    expect((await drop(one)).status).toBe(422);
  });

  it('goes through once every live BC holds a verdict at the requirement', async () => {
    const only = await carrier(1);
    await rows(sql`
      INSERT INTO requirement_criterion_verdicts (requirement_id, requirement_criterion_id, verdict, reason, evidence, release_version, author_user_id, author_agency)
      SELECT ${requirementId}, bc.id, 'short', 'judged at the requirement', ARRAY['judge.txt'], '1.0.0', ${world.ownerId}, 'agent'
        FROM requirement_criteria bc WHERE bc.requirement_id = ${requirementId} AND bc.retired_revision IS NULL`);
    const res = await drop(only);
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  });

  it('goes through for an issue carrying no requirement', async () => {
    const loose = (
      await createTestIssue(world.projectId, world.ownerId, 3, {
        status: 'open',
        createdAt: new Date(),
      })
    ).id;
    expect((await drop(loose)).status).toBeLessThan(300);
  });
});
