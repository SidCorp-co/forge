import type { ReleaseShipped } from '@forge/contracts/release-page';
import type { ReleaseApprovalView, ReleaseDetail } from '@forge/contracts/releases';
import { describe, expect, it } from 'vitest';
import type { RangeChange } from '../release-batch/index.js';
import { actionsOf, approvalOf, buildOf, headerOf, technicalOf } from './sections.js';

const HEAD = 'c'.repeat(40);
const UNREAD: ReleaseShipped = { state: 'unread', why: 'planted' };
/** A range reading kept without its changed files, unless they are given. */
const kept = (shipped: ReleaseShipped, changed: RangeChange[] | null = null) => ({
  shipped,
  changed,
});
const OWNER = { id: 'u-1', name: 'Linh', kind: 'human' as const };

function detail(over: Partial<ReleaseDetail> = {}): ReleaseDetail {
  return {
    version: '0.2.0',
    state: 'shipped',
    head: HEAD,
    approval: null,
    approvalRequired: false,
    notes: {
      sections: [],
      designs: [],
      withoutNotes: [],
      skipped: [],
      reworked: [],
      language: 'en',
      attention: [],
    },
    issues: [],
    changes: {
      surfaces: [],
      risks: [],
      unclassified: [],
      boxRead: [],
      shipsNothing: false,
    },
    ...over,
  } as ReleaseDetail;
}

function approval(over: Partial<ReleaseApprovalView>): ReleaseApprovalView {
  return {
    id: 'a-1',
    requestedBy: OWNER,
    requestedAt: '2026-10-09T08:00:00.000Z',
    evidence: { environment: 'beta', commit: HEAD, reading: 'GET /health 200' },
    note: null,
    decision: null,
    decidedBy: null,
    decidedAt: null,
    reason: null,
    carried: [],
    ...over,
  };
}

describe('who approved the release (BC-1, BC-12)', () => {
  // ISS-1164 (REQ-70 BC-1): the header names who may approve it, beside who decided
  it('lists the release approvers in the header, beside the approval', () => {
    const ADA = { id: 'u-2', name: 'Ada', kind: 'human' as const };
    const header = headerOf(detail({ approvers: [OWNER, ADA], approvalRequired: true }));
    expect(header.approvers?.map((a) => a.name)).toEqual(['Linh', 'Ada']);
    expect(header.approval.state).toBe('not_asked');
  });

  it('reads "not asked" where the setting asks nobody and nobody approved', () => {
    expect(approvalOf(detail())).toEqual({
      required: false,
      state: 'not_asked',
      by: null,
      at: null,
    });
  });

  it('reads pending where the setting asks and nobody has decided', () => {
    expect(approvalOf(detail({ approvalRequired: true, state: 'awaiting_approval' })).state).toBe(
      'pending',
    );
    expect(approvalOf(detail({ approval: approval({}) })).state).toBe('pending');
  });

  it('names who approved and when, even where the setting asked nobody', () => {
    const at = '2026-10-09T09:00:00.000Z';
    expect(
      approvalOf(
        detail({ approval: approval({ decision: 'approved', decidedBy: OWNER, decidedAt: at }) }),
      ),
    ).toEqual({ required: false, state: 'approved', by: OWNER, at });
  });

  // REQ-79 r6 as the owner ruled on 2026-11-06 (routine approval is a defect, ISS-1071): a release
  // that went ahead with no person approving says so only where the project requires an approval;
  // where none is required nobody was asked, whatever the gate recorded
  it('reads unapproved only where an approval is required, and not asked where none is', () => {
    const at = '2026-10-09T10:00:00.000Z';
    expect(approvalOf(detail({ unapproved: { at }, approvalRequired: true }))).toEqual({
      required: true,
      state: 'unapproved',
      by: null,
      at,
    });
    expect(approvalOf(detail({ unapproved: { at } }))).toEqual({
      required: false,
      state: 'not_asked',
      by: null,
      at: null,
    });
    expect(approvalOf(detail({ unapproved: { at }, approval: approval({}) })).state).toBe(
      'not_asked',
    );
    const decided = approval({ decision: 'approved', decidedBy: OWNER, decidedAt: at });
    expect(approvalOf(detail({ unapproved: { at }, approval: decided })).state).toBe('approved');
  });
});

describe('the build a page describes', () => {
  it('is the release head, and none on a draft or a head that is not a full commit', () => {
    expect(buildOf(detail())).toBe(HEAD);
    expect(buildOf(detail({ state: 'draft' }))).toBeNull();
    expect(buildOf(detail({ head: 'abc1234' }))).toBeNull();
  });
});

const NO_NOTES = detail().notes;

describe('what an admin must do (BC-7) and the technical notes (BC-9)', () => {
  const artifact = (
    ref: string,
    change: 'added' | 'changed' | 'removed',
    carriedBy: string | null = null,
  ) => ({
    ref,
    change,
    issues: ['ISS-1'],
    carriedBy,
  });
  const changes: ReleaseDetail['changes'] = {
    surfaces: [
      {
        surface: 'data',
        count: 2,
        shipsNothing: false,
        issues: ['ISS-1'],
        artifacts: [
          artifact('packages/core/drizzle/migrations/0478_highlights.sql', 'added'),
          artifact('release_highlights', 'added'),
        ],
      },
      {
        surface: 'config',
        count: 2,
        shipsNothing: false,
        issues: ['ISS-1'],
        artifacts: [
          artifact('release.approval.required', 'changed'),
          artifact('shares.write', 'added'),
        ],
      },
      {
        surface: 'api',
        count: 2,
        shipsNothing: false,
        issues: ['ISS-1'],
        artifacts: [
          artifact('GET /api/projects/:id/releases/:version/page', 'added'),
          artifact('package.json', 'changed'),
        ],
      },
      {
        surface: 'ui',
        count: 1,
        shipsNothing: false,
        issues: ['ISS-2'],
        artifacts: [artifact('settings.retention', 'added', 'ISS-7')],
      },
    ],
    risks: [],
    unclassified: [],
    boxRead: [],
    shipsNothing: false,
  };

  it('derives settings, migrations and permissions from what the release ships, naming each artifact', () => {
    expect(actionsOf(changes, UNREAD, NO_NOTES, 'draft')).toEqual([
      {
        kind: 'migration',
        ref: 'packages/core/drizzle/migrations/0478_highlights.sql',
        sentence: 'Back up the database before this release deploys: it changes the schema.',
        issues: ['ISS-1'],
      },
      {
        kind: 'setting',
        ref: 'release.approval.required',
        sentence: expect.stringMatching(/^Check release\.approval\.required/),
        issues: ['ISS-1'],
      },
      {
        kind: 'permission',
        ref: 'shares.write',
        sentence: expect.stringMatching(/^Grant shares\.write/),
        issues: ['ISS-1'],
      },
    ]);
  });

  it('adds the technical notes, migrations, contracts and dependencies', () => {
    const t = technicalOf(
      detail({
        changes,
        notes: {
          sections: [
            {
              section: 'Added',
              entries: [
                {
                  key: 'ISS-1',
                  title: 'Page',
                  heading: null,
                  userFacing: 'A page.',
                  technical: 'New table.',
                  adminSteps: [],
                },
              ],
            },
          ],
          designs: [],
          withoutNotes: [],
          skipped: [],
          reworked: [],
          language: 'en',
          attention: [],
        },
      }),
      kept(UNREAD),
      null,
    );
    expect(t.notes).toEqual([{ issueKey: 'ISS-1', title: 'Page', technical: 'New table.' }]);
    expect(t.migrations).toEqual(['packages/core/drizzle/migrations/0478_highlights.sql']);
    expect(t.contracts).toEqual(['GET /api/projects/:id/releases/:version/page', 'package.json']);
    expect(t.dependencies).toEqual(['package.json']);
  });
});

describe('what the commit range ships adds to what the issues named (BC-7, BC-9)', () => {
  const none = {
    surfaces: [],
    risks: [],
    unclassified: [],
    boxRead: [],
    shipsNothing: false,
  };
  const shipped: ReleaseShipped = {
    state: 'read',
    base: 'a'.repeat(40),
    head: HEAD,
    unrecognisedMigrations: [],
    migrations: [
      'packages/core/drizzle/migrations/0477_preview.sql',
      'packages/core/drizzle/migrations/0478_page.sql',
    ],
    contracts: ['added GET /api/previews'],
    dependencies: ['packages/core: added zod 4.6.5'],
    settings: [
      { name: 'PREVIEW_DOMAIN', required: false },
      { name: 'FORGE_VAULT_KEY', required: true },
    ],
    unchecked: [],
  };

  it('asks an admin once for the migrations, naming no file, and for each new required setting though no issue filled a field', () => {
    const items = actionsOf(none, shipped, NO_NOTES, 'draft');
    expect(items.map((i) => `${i.kind}:${i.ref}`)).toEqual([
      'migration:packages/core/drizzle/migrations/0477_preview.sql, packages/core/drizzle/migrations/0478_page.sql',
      'setting:FORGE_VAULT_KEY',
    ]);
    expect(items[0]?.sentence).toBe(
      'Back up the database before this release deploys: it changes the schema.',
    );
    expect(items[0]?.sentence).not.toMatch(/\.sql/);
    expect(items[1]?.sentence).toMatch(/^Set FORGE_VAULT_KEY/);
  });

  it('says an item once where an issue also named it, keeping that issue', () => {
    const named = {
      ...none,
      surfaces: [
        {
          surface: 'data' as const,
          count: 1,
          shipsNothing: false,
          issues: ['ISS-491'],
          artifacts: [
            {
              ref: 'packages/core/drizzle/migrations/0477_preview.sql',
              change: 'added' as const,
              issues: ['ISS-491'],
              carriedBy: null,
            },
          ],
        },
      ],
    };
    const items = actionsOf(named, shipped, NO_NOTES, 'draft');
    const mig = items.filter((i) => i.kind === 'migration');
    expect(mig).toHaveLength(1);
    expect(mig[0]?.issues).toEqual(['ISS-491']);
    expect(mig[0]?.ref?.split(', ').filter((r) => r.endsWith('0477_preview.sql'))).toHaveLength(1);
  });

  it('lists the derived migrations, contracts, dependencies and every new setting in the developer notes', () => {
    const t = technicalOf(detail({ changes: none }), kept(shipped), null);
    expect(t.migrations).toHaveLength(2);
    expect(t.contracts).toEqual(['added GET /api/previews']);
    expect(t.dependencies).toEqual(['packages/core: added zod 4.6.5']);
    expect(t.settings).toEqual(['FORGE_VAULT_KEY (required)', 'PREVIEW_DOMAIN (optional)']);
  });

  it('claims nothing from a range it did not read', () => {
    expect(actionsOf(none, UNREAD, NO_NOTES, 'draft')).toEqual([]);
    expect(technicalOf(detail({ changes: none }), kept(UNREAD), null).migrations).toEqual([]);
  });
});

describe('a read range is what the release ships, whatever its issues landed before (BC-7, BC-9)', () => {
  // J7 on 0.4.0-dev.223: the developer view said "Read from the range 4c9ea53..3b5e47c" and listed
  // migration 0493, the journal and 7 contract files that range does not change: 0493 shipped in
  // dev.222, and an issue carried again brought its whole landing. Action required asked for a backup
  // for both, the journal read as a schema change.
  const MIG = 'packages/core/drizzle/migrations/0493_requirement_reviews.sql';
  const JOURNAL = 'packages/core/drizzle/migrations/meta/_journal.json';
  const SNAPSHOT = 'packages/core/drizzle/migrations/meta/0493_snapshot.json';
  const landed = (surface: 'data' | 'api' | 'config', refs: string[]) => ({
    surface,
    count: refs.length,
    shipsNothing: false,
    issues: ['ISS-488'],
    artifacts: refs.map((ref) => ({
      ref,
      change: 'added' as const,
      issues: ['ISS-488'],
      carriedBy: null,
    })),
  });
  const earlier: ReleaseDetail['changes'] = {
    surfaces: [
      landed('data', [MIG, JOURNAL, SNAPSHOT]),
      landed('api', ['packages/contracts/src/requirements.ts', 'packages/core/src/x/routes.ts']),
      landed('config', ['scripts/check-x.mjs', 'packages/core/package.json']),
    ],
    risks: [],
    unclassified: [],
    boxRead: [],
    shipsNothing: false,
  };
  const quiet: ReleaseShipped = {
    state: 'read',
    base: '4c9ea53'.padEnd(40, '0'),
    head: HEAD,
    migrations: [],
    unrecognisedMigrations: [],
    contracts: [],
    dependencies: [],
    settings: [],
    unchecked: [],
  };

  it('lists no migration, contract or dependency the range does not change', () => {
    const t = technicalOf(detail({ changes: earlier }), kept(quiet), null);
    expect(t.migrations).toEqual([]);
    expect(t.contracts).toEqual([]);
    expect(t.dependencies).toEqual([]);
  });

  it('asks an admin for nothing the range does not ship', () => {
    expect(actionsOf(earlier, quiet, NO_NOTES, 'draft')).toEqual([]);
  });

  it('keeps an issue on an item the range ships and its landing names', () => {
    const ships = { ...quiet, migrations: [MIG] };
    expect(technicalOf(detail({ changes: earlier }), kept(ships), null).migrations).toEqual([MIG]);
    expect(actionsOf(earlier, ships, NO_NOTES, 'draft')).toEqual([
      expect.objectContaining({ kind: 'migration', ref: MIG, issues: ['ISS-488'] }),
    ]);
  });

  it('never reads the journal or a snapshot as a migration, where the range is unread too', () => {
    expect(technicalOf(detail({ changes: earlier }), kept(UNREAD), null).migrations).toEqual([MIG]);
    expect(
      actionsOf(earlier, UNREAD, NO_NOTES, 'draft').filter((a) => a.kind === 'migration'),
    ).toEqual([expect.objectContaining({ ref: MIG })]);
  });
});
