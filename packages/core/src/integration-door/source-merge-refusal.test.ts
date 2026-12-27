// @direct-test-of packages/core/src/integration-door/source-routes.ts
// ISS-1505 / FB-890: the guessed merge path on the source door answered a bare 404. It is refused by
// name, naming the door that merges and the approved release it needs.
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { errorHandler } from '../middleware/error.js';

vi.mock('../permissions/index.js', async () => {
  const d = await import('../middleware/declared-permission.js');
  const pass = () => async (_c: unknown, next: () => Promise<void>) => next();
  return {
    onArg: d.onArg,
    onResolved: d.onResolved,
    permissionless: d.permissionless,
    byRule: d.byRule,
    requiresByRule: pass,
    requiresInstanceAdmin: pass,
    requiresSelf: pass,
    requiresOwnCredential: pass,
    requiresPublic: pass,
    actorFor: (id: string) => ({ id }),
    projectResource: (id: string) => ({ id }),
    requireCan: async () => {},
    requiresOnParam: pass,
    requiresOnResolved: pass,
    requiresNoPermission: pass,
    requireDeclared: () => {},
    requireDeclaredOn: async () => {},
  };
});

const { registerSourceRoutes } = await import('./source-routes.js');

describe('POST …/integrations/source/change-requests/:number/merge', () => {
  it('is refused by name, pointing at the merge door and the approved release', async () => {
    // biome-ignore lint/suspicious/noExplicitAny: the routes' AuthVars carry more than a test sets
    const app = new Hono<any>();
    app.use('*', async (c, next) => {
      c.set('userId', 'u1');
      await next();
    });
    registerSourceRoutes(app);
    app.onError(errorHandler as never);
    const res = await app.request(
      '/00000000-0000-4000-8000-000000000001/integrations/source/change-requests/12/merge',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
    );
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    expect(res.status).toBe(400);
    expect(body.error?.code).toBe('CHANGE_REQUEST_MERGE_NOT_HERE');
    expect(body.error?.message).toContain('POST /api/issues/:id/merge-pull-request');
    expect(body.error?.message).toContain('approved');
  });
});
