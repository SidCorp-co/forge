/**
 * ISS-1575 — a project's Google Sheet is read through its service account, read-only. Each test plants
 * the failure it names: a sheet not shared with the account answers the address to share it with, a
 * write call or a second scope in this directory turns the read-only pin red, and the rows come back
 * framed as data.
 *
 * @direct-test-of packages/core/src/integrations/google/read.ts
 * @direct-test-of packages/core/src/integrations/google/client.ts
 * @direct-test-of packages/core/src/integrations/google/auth.ts
 * @direct-test-of packages/core/src/integrations/google/scopes.ts
 */

import { generateKeyPairSync } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const held = vi.hoisted(() => ({
  bindings: [] as unknown[],
  secrets: {} as Record<string, unknown>,
  granted: true,
}));

vi.mock('../index.js', () => ({
  listBindingsForProject: async () => held.bindings,
  decryptConnectionSecrets: () => held.secrets,
  getIntegration: () => ({}),
  grantHolds: () => held.granted,
  notGrantedMessage: () => 'agents hold no access to this binding',
  noBindingDoor: async () => 'the door that binds it',
  holdersToAsk: async () => 'whom to ask',
  isPreviousCredentialValid: () => false,
}));

const { readProjectSheet, sheetFromLink } = await import('./read.js');
const { GOOGLE_SCOPES, SHEETS_READONLY_SCOPE } = await import('./scopes.js');

const EMAIL = 'forge-reader@sid-forge.iam.gserviceaccount.com';
const SHEET = '1nIF1ehhAbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const LINK = `https://docs.google.com/spreadsheets/d/${SHEET}/edit?usp=sharing#gid=77`;

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const keyJson = JSON.stringify({
  type: 'service_account',
  client_email: EMAIL,
  private_key: privateKey,
  private_key_id: 'k1',
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Call {
  url: string;
  method: string;
  scope?: string;
}

/** A Google that answers the token endpoint and the Sheets calls, and writes each call down. */
function google(sheets: { shared: boolean; rows?: unknown[][] }) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url === 'https://oauth2.googleapis.com/token') {
      const assertion = new URLSearchParams(String(init?.body)).get('assertion') ?? '';
      const payload = JSON.parse(
        Buffer.from(assertion.split('.')[1] ?? '', 'base64url').toString(),
      );
      calls.push({ url, method, scope: payload.scope });
      return json(200, { access_token: 'ya29.stub', expires_in: 3600 });
    }
    calls.push({ url, method });
    if (!sheets.shared) return json(403, { error: { status: 'PERMISSION_DENIED' } });
    if (url.includes('/values/')) {
      // the range is honoured as Google honours it: a row past the last one asked is not sent
      const last = /:ZZ(\d+)$/.exec(
        decodeURIComponent(url.split('/values/')[1] ?? '').split('?')[0] ?? '',
      );
      const values = (sheets.rows ?? []).slice(0, last ? Number(last[1]) : undefined);
      return json(200, { range: 'Feedback!A1:ZZ100', values });
    }
    return json(200, {
      properties: { title: 'Feedback CRM' },
      sheets: [
        { properties: { title: 'Summary', sheetId: 0 } },
        { properties: { title: 'Feedback', sheetId: 77 } },
      ],
    });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

beforeEach(() => {
  held.granted = true;
  held.secrets = { serviceAccountJson: keyJson };
  held.bindings = [
    {
      binding: {
        id: 'b1',
        provider: 'google',
        active: true,
        createdAt: new Date(0),
        config: null,
      },
      connection: { id: 'c1', active: true },
    },
  ];
});

describe('ISS-1575: a linked sheet is read, or the address to share it with is named', () => {
  it('reads the tab the link names, bounded, with every Google call a GET at the read-only scope', async () => {
    const g = google({
      shared: true,
      rows: [
        ['Feedback', 'Status'],
        ['dark mode', 'open'],
      ],
    });
    const read = await readProjectSheet({ projectId: 'p', link: LINK, fetchImpl: g.fetchImpl });
    expect(read.title).toBe('Feedback CRM');
    expect(read.tabs).toEqual(['Summary', 'Feedback']);
    expect(read.rowCount).toBe(2);
    expect(read.data).toContain('dark mode\topen');
    // a sheet is a person's text: the rows ride inside the data frame
    expect(read.data).toContain('UNTRUSTED_DATA');
    // the link's #gid chose the tab, and the request bounded it to the default rows
    const values = g.calls.find((c) => c.url.includes('/values/'));
    expect(decodeURIComponent(values?.url ?? '')).toContain("'Feedback'!A1:ZZ101");
    expect(g.calls.filter((c) => !c.url.includes('oauth2')).map((c) => c.method)).toEqual([
      'GET',
      'GET',
    ]);
    expect(g.calls.find((c) => c.url.includes('oauth2'))?.scope).toBe(SHEETS_READONLY_SCOPE);
    expect(read.readAs).toBe(EMAIL);
  });

  it('refuses a sheet not shared with the account by name, in one line naming the address to share it with', async () => {
    const g = google({ shared: false });
    const refused = await readProjectSheet({
      projectId: 'p',
      link: LINK,
      fetchImpl: g.fetchImpl,
    }).catch((e) => e);
    expect(refused.refusals[0].code).toBe('GOOGLE_SHEET_NOT_SHARED');
    const detail: string = refused.refusals[0].detail;
    expect(detail).toContain(EMAIL);
    expect(detail).toContain('Viewer');
    expect(detail).not.toContain('\n');
    // nothing here asks for rows to be pasted
    expect(detail).not.toMatch(/paste|d\u00e1n/i);
  });

  it('cuts to the rows asked and says it did', async () => {
    const rows = Array.from({ length: 5 }, (_, i) => [`row ${i}`]);
    const g = google({ shared: true, rows });
    const read = await readProjectSheet({
      projectId: 'p',
      link: LINK,
      rows: 3,
      fetchImpl: g.fetchImpl,
    });
    expect(read.rowCount).toBe(3);
    expect(read.truncated).toEqual({ returned: 3, limit: 3 });
    expect(read.data).not.toContain('row 3');
  });

  it('says a tab of more rows than the default was cut, which a request of exactly the limit cannot tell (ISS-1575)', async () => {
    const g = google({ shared: true, rows: Array.from({ length: 191 }, (_, i) => [`row ${i}`]) });
    const read = await readProjectSheet({ projectId: 'p', link: LINK, fetchImpl: g.fetchImpl });
    expect(read.rowCount).toBe(100);
    expect(read.truncated).toEqual({ returned: 100, limit: 100 });
    // a tab of exactly the limit is not cut
    const exact = google({
      shared: true,
      rows: Array.from({ length: 100 }, (_, i) => [`row ${i}`]),
    });
    expect(
      (await readProjectSheet({ projectId: 'p', link: LINK, fetchImpl: exact.fetchImpl }))
        .truncated,
    ).toBeNull();
  });

  it('scrubs a secret a cell holds, and flattens a cell that would break a row', async () => {
    const g = google({
      shared: true,
      rows: [['token', 'Bearer abcdefghijklmnopqrstuvwxyz0123456789\nnext']],
    });
    const read = await readProjectSheet({ projectId: 'p', link: LINK, fetchImpl: g.fetchImpl });
    expect(read.data).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    expect(read.redacted).toBe(true);
  });

  it('refuses by name what it cannot read: no binding, no access granted, no sheet named, a tab the link does not hold', async () => {
    const g = google({ shared: true, rows: [['a']] });
    held.bindings = [];
    expect(
      (
        await readProjectSheet({ projectId: 'p', link: LINK, fetchImpl: g.fetchImpl }).catch(
          (e) => e,
        )
      ).refusals[0].code,
    ).toBe('GOOGLE_NO_BINDING');
    beforeEachBinding();
    held.granted = false;
    expect(
      (
        await readProjectSheet({ projectId: 'p', link: LINK, fetchImpl: g.fetchImpl }).catch(
          (e) => e,
        )
      ).refusals[0].code,
    ).toBe('GOOGLE_NOT_GRANTED');
    held.granted = true;
    expect(
      (await readProjectSheet({ projectId: 'p', fetchImpl: g.fetchImpl }).catch((e) => e))
        .refusals[0].code,
    ).toBe('GOOGLE_NO_SPREADSHEET');
    expect(
      (
        await readProjectSheet({
          projectId: 'p',
          link: `https://docs.google.com/spreadsheets/d/${SHEET}/edit#gid=999`,
          fetchImpl: g.fetchImpl,
        }).catch((e) => e)
      ).refusals[0].code,
    ).toBe('GOOGLE_BAD_RANGE');
    // nothing was sent to Google for the first three
    expect(g.calls.filter((c) => c.url.includes('/values/'))).toHaveLength(0);
  });
});

function beforeEachBinding() {
  held.bindings = [
    {
      binding: { id: 'b1', provider: 'google', active: true, createdAt: new Date(0), config: null },
      connection: { id: 'c1', active: true },
    },
  ];
}

describe('ISS-1575: a sheet link is parsed, never guessed', () => {
  it('takes the spreadsheet id and the gid from a Sheets address and nothing else', () => {
    expect(sheetFromLink(LINK)).toEqual({ spreadsheetId: SHEET, gid: 77 });
    expect(sheetFromLink(`https://docs.google.com/spreadsheets/u/1/d/${SHEET}/edit`)).toEqual({
      spreadsheetId: SHEET,
      gid: null,
    });
    expect(sheetFromLink(`https://evil.example/spreadsheets/d/${SHEET}/edit`)).toBeNull();
    expect(sheetFromLink('not a link')).toBeNull();
  });
});

describe('ISS-1575: the integration only reads', () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const sources = readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => [f, readFileSync(join(dir, f), 'utf8')] as const);

  it('asks Google for the one read-only scope', () => {
    expect(GOOGLE_SCOPES).toEqual([SHEETS_READONLY_SCOPE]);
    expect(SHEETS_READONLY_SCOPE.endsWith('.readonly')).toBe(true);
    for (const [file, text] of sources) {
      // no scope URL that is not the read-only one
      const scopes = text.match(/googleapis\.com\/auth\/[a-z.]+/g) ?? [];
      expect(
        scopes.filter((s) => !s.endsWith('.readonly')),
        file,
      ).toEqual([]);
    }
  });

  it('holds no call that is not a GET against the Sheets API, and no write helper', () => {
    for (const [file, text] of sources) {
      if (file === 'auth.ts') continue; // the token exchange is the one POST, to Google's token endpoint
      expect(text, file).not.toMatch(/method:\s*'(?!GET')/);
      expect(text, file).not.toMatch(
        /\b(updateValues|appendValues|batchUpdate|:append|valueInputOption)\b/,
      );
    }
  });
});
