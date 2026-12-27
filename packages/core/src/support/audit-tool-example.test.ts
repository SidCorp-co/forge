// @direct-test-of packages/core/src/support/audit-tool.ts
import {
  ROLE_RUBRICS,
  rubricFaults,
  SELF_AUDIT_SHAPE,
  selfAuditRequestSchema,
} from '@forge/contracts/support-reply-audit';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { guideRoutes } from '../guides/routes.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { errorHandler } from '../middleware/error.js';
import type { RequestIdVars } from '../middleware/request-id.js';
import { strictBody } from '../middleware/zod-validator.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const app = new Hono<{ Variables: RequestIdVars }>();
app.onError(errorHandler);
app.post('/', strictBody(selfAuditRequestSchema, SELF_AUDIT_SHAPE), (c) => c.json({ ok: true }));
const post = (body: unknown) =>
  app.request('/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

async function card() {
  const res = await guideRoutes.request(
    `/guides/doors.md?door=${encodeURIComponent('POST /api/projects/:id/self-audits')}`,
  );
  expect(res.status).toBe(200);
  const page = await res.text();
  const block = (label: string) => {
    const at = page.indexOf(label);
    const body = at < 0 ? undefined : page.slice(at).match(/```json\n([\s\S]*?)\n```/)?.[1];
    return body ? (JSON.parse(body) as { as: 'master' | 'run'; failed: never }) : null;
  };
  return { page, rest: block('Example over REST') };
}

describe('the audit.self card shows a REST example its door accepts as written (ISS-2252)', () => {
  it('the REST example posted to the self-audits body is accepted, its lines its role’s', async () => {
    const { rest } = await card();
    expect(rest).not.toBeNull();
    expect((await post(rest)).status).toBe(200);
    expect(rubricFaults(rest?.as ?? 'run', rest?.failed)).toEqual([]);
  });

  it('planted: the MCP example, projectId in the body, is refused at /projectId', async () => {
    const res = await post({
      projectId: '<project uuid>',
      as: 'run',
      output: { kind: 'issue', ref: 'ISS-1' },
      failed: [],
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('projectId');
  });

  it('names every line of the master and run rubrics', async () => {
    const { page } = await card();
    for (const role of ['master', 'run'] as const) {
      for (const line of Object.keys(ROLE_RUBRICS[role]))
        expect(page, `${role}: ${line}`).toContain(line);
    }
  });
});

describe("the master's true-status line counts a criterion recorded as not yet run", () => {
  it('passes the honest record and fails wording that reads an unrun criterion as passing', () => {
    expect(ROLE_RUBRICS.master.state_true).toContain(
      'A criterion recorded as not yet run, to be judged after the landing or release, is a true record; wording an unrun criterion as passing is not.',
    );
  });
});
