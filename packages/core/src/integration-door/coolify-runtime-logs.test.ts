// ISS-2319: a release run reads its target's running log through the deploy binding, and only reads.
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorHandler } from '../middleware/error.js';

const state = vi.hoisted(() => ({ coolifyRows: [] as unknown[] }));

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
    requiresPublic: pass,
    requiresOnParam: pass,
    requiresOnResolved: pass,
    requiresNoPermission: pass,
    requireDeclared: () => {},
    requireDeclaredOn: async () => {},
  };
});

vi.mock('../integrations/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../integrations/index.js')>()),
  buildContextFromBinding: () => ({
    config: { baseUrl: 'https://coolify.test' },
    secrets: { apiToken: 'tok-live-abcdef' },
  }),
}));

vi.mock('../release-batch/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../release-batch/index.js')>()),
  activeCoolifyIntegrations: async () => state.coolifyRows,
}));

const { registerCoolifyDeployRoutes } = await import('./coolify-routes.js');

const P = '00000000-0000-4000-8000-000000000001';

function app() {
  // biome-ignore lint/suspicious/noExplicitAny: the routes' AuthVars carry more than a test sets
  const a = new Hono<any>();
  a.use('*', async (c, next) => {
    c.set('userId', 'u1');
    await next();
  });
  registerCoolifyDeployRoutes(a);
  a.onError(errorHandler);
  return a;
}

describe('the running container log door (ISS-2319)', () => {
  const bound = (environment: string | null = 'production', targets = ['app-own']) => [
    {
      id: 'i1',
      environment,
      config: { targets: targets.map((resourceUuid) => ({ resourceUuid })) },
      pair: {},
    },
  ];
  const door = `/${P}/integrations/coolify/runtime-logs`;
  const sent: string[] = [];

  beforeEach(() => {
    sent.length = 0;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      sent.push(`${init.method} ${new URL(url).pathname}`);
      const envs = [
        { key: 'NODE_ENV', value: 'production' },
        { key: 'MAIL_FROM_PASSWORD', value: 'sunflowerfield' },
        { key: 'UPSTREAM', value: 'q7Zr-91xk-LmPd' },
      ];
      const logs =
        'boot production\nlogin sunflowerfield failed\nupstream q7Zr-91xk-LmPd refused\nexit 1';
      return new Response(JSON.stringify(url.includes('/envs') ? envs : { logs }));
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const refused = async (path: string, init?: RequestInit) => {
    const res = await app().request(path, init);
    const body = (await res.json()) as { error: { code: string; message: string } };
    return body.error;
  };

  it('answers the recent lines of the bound target by GET alone, the app’s values blanked', async () => {
    state.coolifyRows = bound();
    const res = await app().request(`${door}?environment=production&lines=50`);
    const { logs } = (await res.json()) as { logs: string };
    expect(logs).toContain('exit 1');
    expect(logs).toContain('boot production');
    expect(logs).not.toContain('sunflowerfield');
    expect(logs).not.toContain('q7Zr-91xk-LmPd');
    expect(sent.sort()).toEqual([
      'GET /api/v1/applications/app-own',
      'GET /api/v1/applications/app-own/envs',
      'GET /api/v1/applications/app-own/logs',
    ]);
  });

  it('refuses a project with no deploy binding, naming the binding to add', async () => {
    state.coolifyRows = [];
    const said = await refused(door);
    expect(said.code).toBe('COOLIFY_LOG_BINDING_MISSING');
    expect(said.message).toContain('bind it to the project as a deploy binding');
  });

  it('refuses an environment no binding deploys rather than reading another one', async () => {
    state.coolifyRows = bound('dev');
    const said = await refused(`${door}?environment=production`);
    expect(said.code).toBe('COOLIFY_LOG_BINDING_MISSING');
    expect(said.message).toContain('environment `production`');
    expect(sent).toEqual([]);
  });

  it('refuses a binding with no target, naming what to add to it', async () => {
    state.coolifyRows = bound('production', []);
    const said = await refused(door);
    expect(said.code).toBe('COOLIFY_LOG_BINDING_MISSING');
    expect(said.message).toContain('targets');
  });

  it('refuses an application the binding does not deploy, before Coolify is asked', async () => {
    state.coolifyRows = bound();
    const said = await refused(`${door}?resourceUuid=another-projects-app`);
    expect(said.code).toBe('COOLIFY_LOG_TARGET_NOT_BOUND');
    expect(sent).toEqual([]);
  });

  it.each([
    ['POST', ''],
    ['PUT', ''],
    ['PATCH', ''],
    ['DELETE', ''],
    ['POST', '/restart'],
    ['GET', '/exec'],
    ['GET', '?action=restart'],
    ['GET', '?command=sh'],
  ])('refuses %s runtime-logs%s by name and sends Coolify nothing', async (method, tail) => {
    state.coolifyRows = bound();
    const said = await refused(`${door}${tail}`, { method });
    expect(said.code).toBe('COOLIFY_LOG_READ_ONLY');
    expect(sent).toEqual([]);
  });

  describe('an application of several services (ISS-2402 c5, FB-1264)', () => {
    const compose = 'services:\n  frontend:\n    image: a\n  backend:\n    image: b\n';
    /** A Coolify that reads `service_name` (`picks`), or one that ignores it. */
    const coolify = (picks: boolean) =>
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const at = new URL(url);
        sent.push(`${init.method} ${at.pathname}${at.search}`);
        if (at.pathname.endsWith('/envs')) return new Response('[]');
        if (!at.pathname.endsWith('/logs')) {
          return new Response(
            JSON.stringify({ build_pack: 'dockercompose', docker_compose_raw: compose }),
          );
        }
        const name = at.searchParams.get('service_name');
        if (picks && name && name !== 'backend' && name !== 'frontend') {
          return new Response(JSON.stringify({ message: 'No container found' }), { status: 404 });
        }
        return new Response(JSON.stringify({ logs: `log of ${picks ? name : 'frontend'}` }));
      });

    it.each(['backend', 'frontend'])('reads the %s log by its service name', async (service) => {
      state.coolifyRows = bound();
      coolify(true);
      const res = await app().request(`${door}?service=${service}`);
      expect(await res.json()).toMatchObject({ service, logs: `log of ${service}` });
    });

    it('refuses a service the application does not run, reading no log', async () => {
      state.coolifyRows = bound();
      coolify(true);
      const said = await refused(`${door}?service=worker`);
      expect(said.code).toBe('COOLIFY_LOG_SERVICE_UNKNOWN');
      expect(said.message).toContain('frontend, backend');
      expect(sent.filter((s) => s.includes('/logs'))).toEqual([]);
    });

    it('asks for a service where none is named', async () => {
      state.coolifyRows = bound();
      coolify(true);
      const said = await refused(door);
      expect(said.code).toBe('COOLIFY_LOG_SERVICE_REQUIRED');
      expect(said.message).toContain('frontend, backend');
    });

    it('never hands one container’s log for a service a Coolify cannot pick', async () => {
      state.coolifyRows = bound();
      coolify(false);
      const said = await refused(`${door}?service=backend`);
      expect(said.code).toBe('COOLIFY_LOG_SERVICE_UNSELECTABLE');
      const body = (await (await app().request(door)).json()) as { note: string };
      expect(body.note).toContain('frontend, backend');
      expect(body.note).toContain('never the whole');
    });
  });
});
