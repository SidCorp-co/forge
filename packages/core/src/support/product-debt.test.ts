// @direct-test-of packages/core/src/support/product-debt.ts
// @direct-test-of packages/core/src/support/product-debt-note.ts
// ISS-1544 (REQ-115): the debt's arithmetic, the daily breach naming its rule, and the note the room
// agent is handed once a day while the debt is above zero.
import { describe, expect, it } from 'vitest';
import { productDebtBreach, productDebtOf } from './product-debt.js';
import { productDebtNote } from './product-debt-note.js';

const FACTS = {
  feedbackOpen: 4,
  feedbackUnlinked: 1,
  issuesOpen: 6,
  issuesUnlinked: 1,
  requirementsDraft: 2,
  requirementsAgreed: 5,
  workflowsNotUpdated: 1,
};

describe('product debt', () => {
  it('adds the four debts and reads the share linked from open work', () => {
    const d = productDebtOf(FACTS);
    expect(d.total).toBe(5);
    expect(d.sharePercent).toBe(80);
  });

  it('a project with nothing open is fully linked and owes nothing', () => {
    const d = productDebtOf({
      ...FACTS,
      feedbackOpen: 0,
      feedbackUnlinked: 0,
      issuesOpen: 0,
      issuesUnlinked: 0,
      requirementsDraft: 0,
      workflowsNotUpdated: 0,
    });
    expect(d).toMatchObject({ total: 0, sharePercent: 100 });
    expect(productDebtBreach(d)).toBeNull();
  });

  it('planted: one unlinked item over zero goes red naming the product_debt rule', () => {
    const clean = productDebtOf({
      ...FACTS,
      feedbackUnlinked: 0,
      issuesUnlinked: 0,
      requirementsDraft: 0,
      workflowsNotUpdated: 0,
    });
    expect(productDebtBreach(clean)).toBeNull();
    const planted = productDebtOf({
      ...FACTS,
      feedbackUnlinked: 1,
      issuesUnlinked: 0,
      requirementsDraft: 0,
      workflowsNotUpdated: 0,
    });
    expect(productDebtBreach(planted)).toMatchObject({ room: 'product', rule: 'product_debt' });
  });
});

describe('the room agent is handed the debt', () => {
  const room = { projectId: 'p1' };
  const at = (day: number) => () => new Date(Date.UTC(2026, 11, day, 9));

  it('once a day per session, while above zero, and keeps the day it told', async () => {
    const kept: string[] = [];
    const deps = {
      read: async () => productDebtOf(FACTS),
      keep: async (_: string, d: string) => void kept.push(d),
    };
    const first = await productDebtNote(
      room,
      { id: 's1', metadata: null },
      { ...deps, now: at(3) },
    );
    expect(first).toContain('Debt 5');
    // ISS-2336 c7: the note names the read that lists what the figure counts
    expect(first).toContain('project.product_debt { projectId }');
    expect(kept).toEqual(['2026-12-03']);
    expect(
      await productDebtNote(
        room,
        { id: 's1', metadata: { productDebtTold: '2026-12-03' } },
        { ...deps, now: at(3) },
      ),
    ).toBeNull();
    expect(
      await productDebtNote(
        room,
        { id: 's1', metadata: { productDebtTold: '2026-12-03' } },
        { ...deps, now: at(4) },
      ),
    ).toContain('Debt 5');
  });

  it('hands nothing at zero, and a failed read hands nothing without throwing', async () => {
    const zero = productDebtOf({
      ...FACTS,
      feedbackUnlinked: 0,
      issuesUnlinked: 0,
      requirementsDraft: 0,
      workflowsNotUpdated: 0,
    });
    expect(
      await productDebtNote(
        room,
        { id: 's', metadata: null },
        { read: async () => zero, keep: async () => {} },
      ),
    ).toBeNull();
    expect(
      await productDebtNote(
        room,
        { id: 's', metadata: null },
        {
          read: async () => {
            throw new Error('db');
          },
          keep: async () => {},
        },
      ),
    ).toBeNull();
  });
});
