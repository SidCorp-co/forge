/**
 * A room agent reads a Google Sheet a person links, and a master reads one over REST (ISS-1575; owner
 * 2026-12-04: "Babo must be able to read Google Sheets; we have a service account"). In SidCRM's room a
 * member linked the Feedback CRM sheet and the agent answered that it could not open it and asked her to
 * paste each row. Here the service account is a stub connection held in the vault, Google is a stub that
 * answers the token endpoint and the Sheets calls, and each case plants the failure it names: a read
 * returns rows, an unshared sheet returns the address to share it with, a project with no grant is
 * refused by name, and nothing but a GET reaches the Sheets API.
 *
 * @direct-test-of packages/core/src/support/sheet-act.ts
 * @direct-test-of packages/core/src/support/sheet-routes.ts
 * @direct-test-of packages/core/src/integration-door/google-routes.ts
 * @direct-test-of packages/core/src/product-door/project-tool.ts
 * @direct-test-of packages/core/src/integrations/google/read.ts
 * @direct-test-of packages/core/src/integrations/google/index.ts
 * @direct-test-of packages/core/src/integrations/google/schemas.ts
 * @direct-test-of packages/core/src/project-config/binding-target-codec.ts
 */

import { generateKeyPairSync } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { api } from '../helpers/api.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

const EMAIL = 'forge-reader@sid-forge.iam.gserviceaccount.com';
const SHEET = '1nIF1ehhAbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const SHARED = `https://docs.google.com/spreadsheets/d/${SHEET}/edit#gid=0`;
const UNSHARED =
  'https://docs.google.com/spreadsheets/d/1UnsharedSheetAbCdEfGhIjKlMnOpQrStUvWxYz01/edit';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

/** Every call that reached Google's hosts, and with what method. */
const google: { url: string; method: string }[] = [];
const realFetch = globalThis.fetch;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const w = new SupportWorld();

beforeAll(async () => {
  vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    if (!/googleapis\.com/.test(url)) return realFetch(input, init);
    google.push({ url, method: init?.method ?? 'GET' });
    if (url.includes('oauth2.googleapis.com')) {
      return json(200, { access_token: 'ya29.stub', expires_in: 3600 });
    }
    if (!url.includes(SHEET)) return json(403, { error: { status: 'PERMISSION_DENIED' } });
    if (url.includes('/values/')) {
      // the range is honoured as Google honours it: a row past the last one asked is not sent
      const last = /:ZZ(\d+)$/.exec(
        decodeURIComponent(url.split('/values/')[1] ?? '').split('?')[0] ?? '',
      );
      return json(200, {
        range: 'Feedback!A1:ZZ100',
        values: sheetRows.slice(0, last ? Number(last[1]) : undefined),
      });
    }
    return json(200, {
      properties: { title: 'Feedback CRM' },
      sheets: [
        { properties: { title: 'Feedback', sheetId: 0 } },
        { properties: { title: 'Feedback CRM', sheetId: 7 } },
        { properties: { title: 'Master CRM', sheetId: 9 } },
      ],
    });
  });
  await w.start();
  await w.bind();
}, 120_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await w.stop();
});

/** The service account held in the vault and bound to the project, agents granted or not. */
async function bindGoogle(agentAccess: 'all' | 'none'): Promise<void> {
  const { createConnection } = await import('../../src/integrations/index.js');
  const { db } = await import('../../src/db/client.js');
  const { integrationBindings } = await import('../../src/db/schema.js');
  const connection = await createConnection({
    ownerId: w.ownerId,
    provider: 'google',
    config: {},
    secrets: {
      serviceAccountJson: JSON.stringify({
        type: 'service_account',
        client_email: EMAIL,
        private_key: privateKey,
      }),
    },
  });
  await db.insert(integrationBindings).values({
    connectionId: connection.id,
    projectId: w.projectId,
    provider: 'google',
    role: 'service',
    agentAccess,
    config: {},
  });
}

/** The rows the stand-in's tab holds. */
let sheetRows: string[][] = [
  ['Feedback', 'Status'],
  ['Dark mode on the dashboard', 'open'],
];

/** The range the last values call asked Google for. */
const asked = () => {
  const last = google.filter((c) => c.url.includes('/values/')).at(-1);
  return decodeURIComponent((last?.url.split('/values/')[1] ?? '').split('?')[0] ?? '');
};

type Acts = (args: Record<string, unknown>) => Promise<Record<string, unknown>>;

async function inTurn<T>(ask: string, turn: (act: Acts, thread: string) => Promise<T>): Promise<T> {
  await w.settleWarm();
  let out: { value: T } | null = null;
  w.box.model = async (t, act) => {
    const m = t.messages.find((x) => x.from !== 'forge' && x.text === ask);
    if (!m) return;
    out = { value: await turn(act as Acts, m.thread) };
  };
  await w.chat.say(w.chat.bob, ask);
  await expect.poll(() => out, { timeout: 30_000 }).not.toBeNull();
  await w.settleWarm();
  w.box.model = async () => {};
  return (out as unknown as { value: T }).value;
}

describe('a room agent reads a linked Google Sheet (ISS-1575)', () => {
  it('refuses by name while the project holds no Google connection, then reads rows once it is bound and granted, and names the address to share an unshared sheet with', async () => {
    const first = await inTurn('Em đọc giúp chị sheet Feedback CRM nhé', async (act, thread) => ({
      none: await act({ action: 'sheet', thread, link: SHARED }),
    }));
    expect(refusalCodes(first.none), JSON.stringify(first.none)).toEqual([
      'SUPPORT_SHEET_NOT_READ',
    ]);
    expect(JSON.stringify(first.none)).toContain('GOOGLE_NO_BINDING');

    // bound, but nobody granted agents the binding: refused by name, nothing sent to Google
    await bindGoogle('none');
    const denied = await inTurn('Đọc lại sheet giúp chị', async (act, thread) =>
      act({ action: 'sheet', thread, link: SHARED }),
    );
    expect(JSON.stringify(denied)).toContain('GOOGLE_NOT_GRANTED');
    expect(google).toEqual([]);

    // granted
    const { db } = await import('../../src/db/client.js');
    await db.execute(
      sql`UPDATE integration_bindings SET agent_access = 'all' WHERE project_id = ${w.projectId}::uuid AND provider = 'google'`,
    );
    const out = await inTurn('Sheet đây em: đọc giúp chị', async (act, thread) => ({
      read: await act({ action: 'sheet', thread, link: SHARED }),
      unshared: await act({ action: 'sheet', thread, link: UNSHARED }),
    }));
    expect(out.read.isError, JSON.stringify(out.read)).toBe(false);
    expect(JSON.stringify(out.read)).toContain('Dark mode on the dashboard');
    expect(JSON.stringify(out.read)).toContain('UNTRUSTED_DATA');
    // the plant: an unshared sheet answers the address to share it with, in one line, never a request for rows
    expect(refusalCodes(out.unshared), JSON.stringify(out.unshared)).toEqual([
      'SUPPORT_SHEET_NOT_READ',
    ]);
    const said = JSON.stringify(out.unshared);
    expect(said).toContain('GOOGLE_SHEET_NOT_SHARED');
    expect(said).toContain(EMAIL);
    expect(said).not.toMatch(/paste|d\u00e1n/i);
    // read-only: every Google call to the Sheets API was a GET
    expect(
      google.filter((c) => c.url.includes('sheets.googleapis.com')).map((c) => c.method),
    ).not.toContain('PUT');
    expect(
      google
        .filter((c) => c.url.includes('sheets.googleapis.com'))
        .every((c) => c.method === 'GET'),
    ).toBe(true);
    // and the cells are kept nowhere in the room's record
    const kept = JSON.stringify(
      await (await import('../helpers/factories.js')).rows(
        sql`SELECT input, output FROM support_actions WHERE project_id = ${w.projectId}::uuid AND tool = 'sheet'`,
      ),
    );
    expect(kept).toContain(SHEET);
    expect(kept).not.toContain('Dark mode');
  });

  it('serves a master the same read over REST, refuses an unknown field and an unshared sheet by name', async () => {
    const ok = await api(
      w.owner,
      'POST',
      `/api/projects/${w.projectId}/integrations/google/sheet-reads`,
      {
        link: SHARED,
        rows: 50,
      },
    );
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, title: 'Feedback CRM', rowCount: 2, readAs: EMAIL });
    const unshared = await api(
      w.owner,
      'POST',
      `/api/projects/${w.projectId}/integrations/google/sheet-reads`,
      { link: UNSHARED },
    );
    expect(unshared.status, JSON.stringify(unshared.body)).toBe(403);
    expect(JSON.stringify(unshared.body)).toContain('GOOGLE_SHEET_NOT_SHARED');
    expect(JSON.stringify(unshared.body)).toContain(EMAIL);
    const extra = await api(
      w.owner,
      'POST',
      `/api/projects/${w.projectId}/integrations/google/sheet-reads`,
      {
        link: SHARED,
        values: [['x']],
      },
    );
    expect(extra.status).toBe(400);
  });
});

describe('ISS-1589: a master reads the same sheet through the project.sheet MCP action', () => {
  let minted: string | undefined;
  const call = async (name: string, args: Record<string, unknown>) => {
    minted ??= (
      await mintPat({
        permissions: ['*'],
        userId: w.ownerId,
        name: 'iss-1589-mcp',
        projectIds: null,
      })
    ).plaintext;
    const plaintext = minted;
    const res = await api(
      plaintext,
      'POST',
      '/mcp',
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      { accept: 'application/json, text/event-stream' },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const result = (res.body as { result: { content: { text: string }[] } }).result;
    return result.content[0]?.text ?? '';
  };

  it('returns the rows the REST door returns, and refuses an unshared sheet and an over-long read by name', async () => {
    const ok = await call('forge_project', {
      action: 'sheet',
      projectId: w.projectId,
      link: SHARED,
      rows: 50,
    });
    expect(ok).toContain('Feedback CRM');
    expect(ok).toContain(EMAIL);
    const unshared = await call('forge_project', {
      action: 'sheet',
      projectId: w.projectId,
      link: UNSHARED,
    });
    expect(unshared).toContain('GOOGLE_SHEET_NOT_SHARED');
    expect(unshared).toContain(EMAIL);
    const tooMany = await call('forge_project', {
      action: 'sheet',
      projectId: w.projectId,
      link: SHARED,
      rows: 1_000_000,
    });
    expect(tooMany).toContain('BAD_REQUEST');
  });
});

describe('ISS-1575: a range read with a tab is read in that tab, never in the first one', () => {
  const read = (body: Record<string, unknown>) =>
    api(w.owner, 'POST', `/api/projects/${w.projectId}/integrations/google/sheet-reads`, {
      link: SHARED,
      ...body,
    });
  it('qualifies a bare range with the tab given beside it', async () => {
    const res = await read({ tab: 'Feedback CRM', range: 'B1:G3' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(asked()).toBe("'Feedback CRM'!B1:G3");
  });

  it('reads the whole tab for a tab alone, and a range that names the same tab as it is', async () => {
    expect((await read({ tab: 'Feedback CRM' })).status).toBe(200);
    expect(asked()).toMatch(/^'Feedback CRM'!A1:ZZ/);
    expect((await read({ tab: 'Feedback CRM', range: "'Feedback CRM'!B1:G3" })).status).toBe(200);
    expect(asked()).toBe("'Feedback CRM'!B1:G3");
  });

  it('refuses by name a range that names a different tab than `tab`, saying where and what is valid', async () => {
    const before = google.length;
    const res = await read({ tab: 'Feedback CRM', range: "'Master CRM'!B1:G3" });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    const said = JSON.stringify(res.body);
    expect(said).toContain('GOOGLE_BAD_RANGE');
    expect(said).toContain('Master CRM');
    expect(said).toContain('Feedback CRM');
    expect(said).toContain('Nothing was read');
    expect(google.slice(before).some((c) => c.url.includes('/values/'))).toBe(false);
  });

  it('says a tab longer than the default was cut, through the door and the room act (ISS-1575)', async () => {
    sheetRows = Array.from({ length: 191 }, (_, i) => [`row ${i}`, 'open']);
    try {
      const res = await read({ tab: 'Feedback CRM' });
      expect(res.body.rowCount, JSON.stringify(res.body)).toBe(100);
      expect(res.body.truncated).toEqual({ returned: 100, limit: 100 });
      const act = await inTurn('Đọc cả tab Feedback CRM', async (a, thread) =>
        a({ action: 'sheet', thread, link: SHARED, tab: 'Feedback CRM' }),
      );
      expect(JSON.stringify(act)).toContain('"truncated":{"returned":100,"limit":100}');
    } finally {
      sheetRows = [
        ['Feedback', 'Status'],
        ['Dark mode on the dashboard', 'open'],
      ];
    }
  });

  it('does the same for the room act, which shares the reader, and refuses the other tab by name', async () => {
    const out = await inTurn('Đọc cột B đến G của tab Feedback CRM', async (act, thread) => {
      const ok = await act({
        action: 'sheet',
        thread,
        link: SHARED,
        tab: 'Feedback CRM',
        range: 'B1:G3',
      });
      const range = asked();
      const other = await act({
        action: 'sheet',
        thread,
        link: SHARED,
        tab: 'Feedback CRM',
        range: "'Master CRM'!B1:G3",
      });
      return { ok, range, other };
    });
    expect(out.ok.isError, JSON.stringify(out.ok)).toBe(false);
    expect(out.range).toBe("'Feedback CRM'!B1:G3");
    expect(JSON.stringify(out.other)).toContain('GOOGLE_BAD_RANGE');
  });

  it("reads a bare range given with no tab as it is, in the link's own tab", async () => {
    expect((await read({ range: 'B1:G3' })).status).toBe(200);
    expect(asked()).toBe('B1:G3');
  });
});

describe('ISS-1575: a Google connection and its binding are shaped by name', () => {
  it('takes the whole key file and a default spreadsheet, and refuses what is not a service-account key', async () => {
    const { googleSecretsSchema, googleConnectionConfigSchema } = await import(
      '../../src/integrations/google/schemas.js'
    );
    const { encodeTarget } = await import('../../src/project-config/binding-target-codec.js');
    expect(
      googleSecretsSchema.safeParse({
        serviceAccountJson: JSON.stringify({
          type: 'service_account',
          client_email: EMAIL,
          private_key: privateKey,
        }),
      }).success,
    ).toBe(true);
    expect(googleSecretsSchema.safeParse({ serviceAccountJson: 'x'.repeat(200) }).success).toBe(
      false,
    );
    // the default sheet is the PROJECT's answer, so the credential tier refuses it
    expect(googleConnectionConfigSchema.safeParse({ defaultSpreadsheetId: SHEET }).success).toBe(
      false,
    );
    expect(
      encodeTarget({ provider: 'google', defaultSpreadsheetId: SHEET } as never),
    ).toMatchObject({ provider: 'google', config: { defaultSpreadsheetId: SHEET } });
  });
});
