/**
 * ISS-1036, read-only since ISS-1575 — the Sheets v4 calls Forge makes on a project's behalf.
 *
 * Every call is a GET carrying a bearer token minted at the read-only scope (`scopes.ts`), so what is
 * built here cannot change a sheet. Nothing returns Google's raw body to a caller: a third party's
 * response has carried tokens and internal identifiers, so a failure is a status plus a sentence
 * Forge wrote.
 */

import { googleAccessToken } from './auth.js';
import { SHEETS_READONLY_SCOPE } from './scopes.js';
import { GoogleApiError, GoogleAuthError } from './types.js';

const SHEETS_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';
const CALL_TIMEOUT_MS = 20_000;

/** The value shape the values API returns. */
export type SheetValues = (string | number | boolean | null)[][];

export interface SheetTab {
  title: string;
  sheetId: number | null;
}

export interface SpreadsheetIdentity {
  spreadsheetId: string;
  title: string | null;
  sheetTitles: string[];
  tabs: SheetTab[];
}

export interface ValuesRange {
  spreadsheetId: string;
  range: string;
  values: SheetValues;
}

export interface GoogleClientArgs {
  connectionId: string;
  serviceAccountJson: string;
  /** The key retained by the ISS-405 rotation window, when one is still inside it. */
  previousServiceAccountJson?: string;
  fetchImpl?: typeof fetch;
}

function describeSheetsFailure(
  status: number,
  route: string,
  spreadsheetId: string,
  clientEmail: string | null,
): GoogleApiError {
  if (status === 401) {
    return new GoogleApiError(
      401,
      route,
      'Google rejected the access token Forge had just minted — the service account was disabled or its key revoked mid-call.',
    );
  }
  if (status === 403) {
    return new GoogleApiError(
      403,
      route,
      `the service account is valid but is not allowed to reach spreadsheet ${spreadsheetId} — share the sheet with ${clientEmail ?? "the account's client_email"} at Viewer.`,
    );
  }
  if (status === 404) {
    return new GoogleApiError(
      404,
      route,
      `Google has no spreadsheet ${spreadsheetId} — check the id, which is the segment between /d/ and /edit in the sheet's URL.`,
    );
  }
  if (status === 400) {
    return new GoogleApiError(
      400,
      route,
      `Google did not take the range asked of spreadsheet ${spreadsheetId} — a tab that does not exist or a malformed A1 range; read the tab names with the sheet's own listing first.`,
    );
  }
  return new GoogleApiError(status, route, `the Google Sheets API answered HTTP ${status}`);
}

async function mintFor(args: GoogleClientArgs): Promise<string> {
  const mint = (serviceAccountJson: string) =>
    googleAccessToken({
      connectionId: args.connectionId,
      serviceAccountJson,
      scope: SHEETS_READONLY_SCOPE,
      ...(args.fetchImpl ? { fetchImpl: args.fetchImpl } : {}),
    });
  try {
    return (await mint(args.serviceAccountJson)).token;
  } catch (err) {
    const recoverable =
      err instanceof GoogleAuthError && err.kind === 'rejected' && args.previousServiceAccountJson;
    if (!recoverable) throw err;
    return (await mint(args.previousServiceAccountJson as string)).token;
  }
}

/** The service account's own address, which is what a sheet is shared with; null where the key will not parse. */
export function clientEmailOf(serviceAccountJson: string): string | null {
  try {
    const parsed = JSON.parse(serviceAccountJson) as { client_email?: unknown };
    return typeof parsed.client_email === 'string' ? parsed.client_email : null;
  } catch {
    return null;
  }
}

/** One authenticated Sheets GET. */
async function get<T>(args: GoogleClientArgs, route: string, spreadsheetId: string): Promise<T> {
  const token = await mintFor(args);
  const doFetch = args.fetchImpl ?? fetch;
  const res = await doFetch(route, {
    method: 'GET',
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw describeSheetsFailure(
      res.status,
      route,
      spreadsheetId,
      clientEmailOf(args.serviceAccountJson),
    );
  }
  return (await res.json()) as T;
}

interface SpreadsheetBody {
  properties?: { title?: string };
  sheets?: { properties?: { title?: string; sheetId?: number } }[];
}

/** Title + tabs. This is what test-connection reads with the token it just minted, so a green card means Google really answered. */
export async function getSpreadsheet(
  args: GoogleClientArgs,
  spreadsheetId: string,
): Promise<SpreadsheetIdentity> {
  const route = `${SHEETS_BASE}/${encodeURIComponent(spreadsheetId)}?fields=properties.title,sheets.properties(title,sheetId)`;
  const body = await get<SpreadsheetBody>(args, route, spreadsheetId);
  const tabs = (body.sheets ?? []).flatMap((s): SheetTab[] =>
    typeof s.properties?.title === 'string'
      ? [{ title: s.properties.title, sheetId: s.properties.sheetId ?? null }]
      : [],
  );
  return {
    spreadsheetId,
    title: body.properties?.title ?? null,
    sheetTitles: tabs.map((t) => t.title),
    tabs,
  };
}

export async function readValues(
  args: GoogleClientArgs,
  spreadsheetId: string,
  range: string,
): Promise<ValuesRange> {
  const route = `${SHEETS_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`;
  const body = await get<{ range?: string; values?: SheetValues }>(args, route, spreadsheetId);
  return { spreadsheetId, range: body.range ?? range, values: body.values ?? [] };
}
