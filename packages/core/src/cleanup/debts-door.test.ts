// @direct-test-of packages/core/src/cleanup/routes.ts
// @direct-test-of packages/core/src/middleware/zod-validator.ts
// @direct-test-of packages/core/src/cleanup/cards.ts
// @direct-test-of packages/core/src/prompt/facts/affordance-cards.ts
// @direct-test-of packages/core/src/guides/catalog.ts
// @direct-test-of packages/core/drizzle/migrations/0893_the_master_intake_page_teaches_carrying_a_repeat_onto_the_open_debt.sql

// FB-1609: a refused debts write showed only the accepted shape, and nothing said what a red is.

import { recordDebtsRequestSchema } from '@forge/contracts/cleanup';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { guideRoutes } from '../guides/routes.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { errorHandler } from '../middleware/error.js';
import type { RequestIdVars } from '../middleware/request-id.js';
import { declaredInputs } from '../middleware/zod-validator.js';
import { cleanupProjectRoutes } from './routes.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const door = cleanupProjectRoutes.routes
  .filter((r) => r.method === 'POST' && r.path === '/:projectId/debts')
  .map((r) => r.handler)
  .find((h) => declaredInputs.get(h as never)?.target === 'json');

const app = new Hono<{ Variables: RequestIdVars }>();
app.onError(errorHandler);
app.post('/', door as never, (c) => c.json({ ok: true }));

const post = async (body: unknown) => {
  const res = await app.request('/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as { detail?: string } };
};

const item = {
  kind: 'debt',
  where: 'packages/core/src/orders/cache.ts',
  detail: 'Two reads repeat one query.',
  impact: { type: 'logic', rating: 'low', reason: 'One extra query.' },
};
const RED_RULE =
  'a check, suite or CI job that ended red and names it in `check`; a defect found by reading code is `debt`';

describe('a refused debts write says each fault first (FB-1609)', () => {
  it('leads its detail with every fault at its path, before the hint and the accepted shape', async () => {
    const res = await post({
      items: [
        { ...item, kind: 'red' },
        { ...item, impact: { ...item.impact, type: 'vibes' } },
      ],
    });
    expect(res.status).toBe(400);
    const detail = res.body.detail ?? '';
    expect(detail).toMatch(/^The body has 2 faults: at \/items\/0\/check, /);
    const red = detail.indexOf('at /items/0/check, a red names the check');
    const type = detail.indexOf('at /items/1/impact/type, impact type "vibes"');
    const shape = detail.indexOf('records cleanup debt');
    expect(red).toBeGreaterThanOrEqual(0);
    expect(type).toBeGreaterThan(red);
    expect(shape).toBeGreaterThan(type);
    expect(detail.indexOf('Accepted body')).toBeGreaterThan(type);
  });

  it('says in the refusal shape what a red is', async () => {
    const res = await post({ items: [{ ...item, kind: 'red' }] });
    expect(res.body.detail).toContain(RED_RULE);
  });
});

describe('the debts card shows what a red is, with one the door accepts (FB-1609)', () => {
  it('serves the rule and a red example the body schema takes as written', async () => {
    const res = await guideRoutes.request(
      `/guides/doors.md?door=${encodeURIComponent('POST /api/projects/:projectId/debts')}`,
    );
    const page = await res.text();
    expect(page).toContain(RED_RULE);
    const example = JSON.parse(page.match(/```json\n([\s\S]*?)\n```/)?.[1] ?? '{}') as {
      items: { kind: string }[];
    };
    expect(example.items.map((i) => i.kind)).toContain('red');
    expect(recordDebtsRequestSchema.safeParse(example).success).toBe(true);
    expect((await post(example)).status).toBe(200);
  });
});

describe('the master guide teaches carrying a repeat onto the open debt, not filing it again (ISS-2345, FB-1731)', () => {
  const flat = (text: string) => text.split(/\s+/).join(' ');
  const read = async (path: string) => flat(await (await guideRoutes.request(path)).text());

  it('says it on the intake page, which lists the evidence door for a debt the ledger holds', async () => {
    const page = await read('/guides/forge-master-intake.md');
    for (const taught of [
      'What an open debt already holds goes onto it as evidence (`debts/<open>/evidence`), never filed again',
      'carried onto the open debt by the exact call the warning gives',
      '`POST /api/projects/:projectId/debts/:debt/evidence`: when you are about to record a defect the open ledger already holds',
    ]) {
      expect(page, taught).toContain(flat(taught));
    }
  });

  it('teaches the carry on the evidence and debts cards', async () => {
    const card = (door: string) => read(`/guides/doors.md?door=${encodeURIComponent(door)}`);
    const evidence = await card('POST /api/projects/:projectId/debts/:debt/evidence');
    expect(evidence).toContain(
      'add what you saw now as evidence on the open debt instead of filing it again',
    );
    expect(evidence).toContain(
      'make the call the warning gives, `{ repeat: <new id> }` on the open debt',
    );
    const debts = await card('POST /api/projects/:projectId/debts');
    expect(debts).toContain(
      flat(
        'a `DEBT_WHERE_OVERLAPS` warning names the call that carries a repeat onto the open debt (`debts/<open>/evidence`)',
      ),
    );
    expect(debts).not.toContain('named on the issue for the Audit to clear together');
  });
});
