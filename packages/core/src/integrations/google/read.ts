/**
 * ISS-1575 — a read of a project's Google Sheet, for every surface that offers it: a room agent's
 * `support.sheet` act and a master's `POST /api/projects/:id/integrations/google/sheet-reads`.
 *
 * Authorisation is the CALLER's job (a room's own project; project membership). What is here is the
 * resolution the refusal-by-name rule turns on: which binding, whether agents are granted it, which
 * spreadsheet, which tab and range, and which of the ways a read can have nothing to act on. The
 * credential is the Google connection held in the vault, reached through the binding: nothing here
 * accepts a key, and no refusal carries one.
 *
 * Read-only by construction (`client.ts`, `scopes.ts`): there is no write function to import.
 */

import {
  GOOGLE_SHEET_ROWS,
  type GoogleSheetRead,
  type GoogleSheetsRefusalCode,
} from '@forge/contracts/integrations';
import { scrubLogText } from '@forge/observability';
import { RefusalError } from '../../lib/refusal.js';
import { markUntrusted } from '../../lib/untrusted-text.js';
import {
  type BindingWithConnection,
  decryptConnectionSecrets,
  getIntegration,
  grantHolds,
  holdersToAsk,
  isPreviousCredentialValid,
  listBindingsForProject,
  noBindingDoor,
  notGrantedMessage,
} from '../index.js';
import { clientEmailOf, type GoogleClientArgs, getSpreadsheet, readValues } from './client.js';
import { GoogleApiError, GoogleAuthError, type GoogleConfig, type GoogleSecrets } from './types.js';

export function refuseGoogle(code: GoogleSheetsRefusalCode, detail: string): RefusalError {
  return new RefusalError([{ code, path: '', detail }], code);
}

/** The project's usable Google binding. A switched-off one is told apart from an absent one. */
async function resolveGoogleBinding(projectId: string): Promise<BindingWithConnection> {
  const rows = (await listBindingsForProject(projectId)).filter(
    (r) => r.binding.provider === 'google',
  );
  if (rows.length === 0) {
    throw refuseGoogle(
      'GOOGLE_NO_BINDING',
      `this project has no Google connection bound, so no sheet can be read. Nothing was sent to Google. ${await noBindingDoor(projectId, 'google')}`,
    );
  }
  const usable = rows
    .filter((r) => r.binding.active && r.connection.active)
    .sort((a, b) => a.binding.createdAt.getTime() - b.binding.createdAt.getTime())[0];
  if (!usable) {
    throw refuseGoogle(
      'GOOGLE_BINDING_DISABLED',
      `this project's Google connection exists but is switched off, and project.admin re-enables it (PUT /api/projects/${projectId}/bindings/:bindingId). Nothing was sent to Google. ${await holdersToAsk(projectId)}`,
    );
  }
  if (!grantHolds(getIntegration('google'), usable.binding)) {
    throw refuseGoogle(
      'GOOGLE_NOT_GRANTED',
      await notGrantedMessage(projectId, 'google', usable.binding.id),
    );
  }
  return usable;
}

async function clientArgsFor(pair: BindingWithConnection): Promise<GoogleClientArgs> {
  const secrets = decryptConnectionSecrets<GoogleSecrets>(pair.connection);
  const serviceAccountJson = secrets.serviceAccountJson;
  if (typeof serviceAccountJson !== 'string' || serviceAccountJson.length === 0) {
    throw refuseGoogle(
      'GOOGLE_NO_CREDENTIAL',
      `the bound Google connection holds no service-account key. Nothing was sent to Google. The key is re-entered with PATCH /api/integration-connections/${pair.connection.id} { secrets: { serviceAccountJson } } (org.admin of its organization, or the account that owns a personal one), or a connection that holds one is bound instead. ${await noBindingDoor(pair.binding.projectId, 'google')}`,
    );
  }
  const previous = secrets.previousServiceAccountJson;
  const carryPrevious =
    typeof previous === 'string' && previous.length > 0 && isPreviousCredentialValid(secrets);
  return {
    connectionId: pair.connection.id,
    serviceAccountJson,
    ...(carryPrevious ? { previousServiceAccountJson: previous } : {}),
  };
}

/** The spreadsheet id and the tab a link names: `/spreadsheets/d/<id>/…` and `gid=<n>` in its fragment or query. */
export function sheetFromLink(link: string): { spreadsheetId: string; gid: number | null } | null {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return null;
  }
  if (url.hostname !== 'docs.google.com') return null;
  const id = /\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{10,200})/.exec(url.pathname)?.[1];
  if (!id) return null;
  const gid = /(?:^|[#&?])gid=(\d+)/.exec(`${url.hash}&${url.search}`)?.[1];
  return { spreadsheetId: id, gid: gid === undefined ? null : Number(gid) };
}

export interface SheetReadRequest {
  projectId: string;
  /** A Sheets link as a person posted it. */
  link?: string | undefined;
  spreadsheetId?: string | undefined;
  /** One tab by its name; the whole tab, to `rows`. */
  tab?: string | undefined;
  /** A1 notation, e.g. `Sheet1!A1:D50`. */
  range?: string | undefined;
  rows?: number | undefined;
  /** Test seam: the HTTP client every Google call goes through. */
  fetchImpl?: typeof fetch;
}

const quoteTab = (tab: string) => `'${tab.replace(/'/g, "''")}'`;

/**
 * A bare tab name is bounded in the request, one row past the limit so a longer tab is told from one of
 * exactly the limit (asking for no more than the limit never returns more, so a cut could not show,
 * ISS-1575); a range that names its own cells goes as it is and is cut on the way back.
 */
function boundedRange(target: string, limit: number): string {
  if (target.includes('!') || /^[A-Za-z]{1,3}\d*(:[A-Za-z]{1,3}\d*)?$/.test(target)) return target;
  return `${quoteTab(target)}!A1:ZZ${limit + 1}`;
}

/** The tab a range names before its `!`, unquoted, or null where the range is bare. */
function tabOfRange(range: string): string | null {
  const at = range.lastIndexOf('!');
  if (at < 0) return null;
  const head = range.slice(0, at);
  return head.startsWith("'") && head.endsWith("'") ? head.slice(1, -1).replace(/''/g, "'") : head;
}

/**
 * The range a read asks Google for. A bare range given with `tab` is read in that tab; a range that
 * names a different tab than `tab` is refused, never read in either (ISS-1575: the tab was dropped
 * and the first tab read). A range with no `tab`, and a tab with no range, stand as they are.
 */
function qualifiedRange(range: string | undefined, tab: string | undefined): string | undefined {
  if (!range) return tab;
  if (!tab) return range;
  const named = tabOfRange(range);
  if (named === null) return `${quoteTab(tab)}!${range}`;
  if (named !== tab) {
    throw refuseGoogle(
      'GOOGLE_BAD_RANGE',
      `range ${range} names tab ${named} but \`tab\` is ${tab}: pass one tab. Valid: a bare range such as B1:G3 beside \`tab\`, or a range that names the same tab (${quoteTab(tab)}!B1:G3). Nothing was read.`,
    );
  }
  return range;
}

function rethrow(err: unknown): never {
  if (err instanceof GoogleAuthError) {
    throw err.kind === 'rejected'
      ? refuseGoogle('GOOGLE_CREDENTIAL_REJECTED', `${err.message} Nothing was read.`)
      : refuseGoogle('GOOGLE_UNREACHABLE', `${err.message}. Nothing was read.`);
  }
  if (err instanceof GoogleApiError) {
    if (err.status === 403) throw refuseGoogle('GOOGLE_SHEET_NOT_SHARED', err.message);
    if (err.status === 404) throw refuseGoogle('GOOGLE_SHEET_NOT_FOUND', err.message);
    if (err.status === 400) throw refuseGoogle('GOOGLE_BAD_RANGE', err.message);
    if (err.status === 401) throw refuseGoogle('GOOGLE_CREDENTIAL_REJECTED', err.message);
    throw refuseGoogle('GOOGLE_HTTP_ERROR', err.message);
  }
  throw err;
}

/**
 * Read one tab and range of a spreadsheet through the project's Google binding. Which spreadsheet:
 * the link's, else the id's, else the binding's declared default, else a refusal; never a guess.
 */
export async function readProjectSheet(request: SheetReadRequest): Promise<GoogleSheetRead> {
  const limit = Math.min(
    Math.max(request.rows ?? GOOGLE_SHEET_ROWS.default, 1),
    GOOGLE_SHEET_ROWS.max,
  );
  const fromLink = request.link ? sheetFromLink(request.link) : null;
  if (request.link && !fromLink) {
    throw refuseGoogle(
      'GOOGLE_NO_SPREADSHEET',
      'that link is not a Google Sheets address (docs.google.com/spreadsheets/d/<id>/…): pass the sheet link as it was posted, or its spreadsheetId. Nothing was sent to Google.',
    );
  }
  const pair = await resolveGoogleBinding(request.projectId);
  const spreadsheetId =
    fromLink?.spreadsheetId ??
    request.spreadsheetId ??
    (pair.binding.config as GoogleConfig | null)?.defaultSpreadsheetId;
  if (!spreadsheetId) {
    throw refuseGoogle(
      'GOOGLE_NO_SPREADSHEET',
      "no sheet was named and this project's Google binding declares no default: pass the sheet link as it was posted, or its spreadsheetId. Nothing was sent to Google.",
    );
  }
  const args = {
    ...(await clientArgsFor(pair)),
    ...(request.fetchImpl ? { fetchImpl: request.fetchImpl } : {}),
  };
  try {
    const sheet = await getSpreadsheet(args, spreadsheetId);
    const gid = fromLink?.gid ?? null;
    const byGid = gid === null ? undefined : sheet.tabs.find((t) => t.sheetId === gid)?.title;
    if (gid !== null && byGid === undefined && !request.range && !request.tab) {
      throw refuseGoogle(
        'GOOGLE_BAD_RANGE',
        `the link names tab gid=${gid}, which this spreadsheet does not hold: its tabs are ${sheet.sheetTitles.join(', ')}. Nothing was read.`,
      );
    }
    const target = qualifiedRange(request.range, request.tab) ?? byGid ?? sheet.tabs[0]?.title;
    if (!target) {
      throw refuseGoogle('GOOGLE_BAD_RANGE', `${spreadsheetId} holds no tab to read.`);
    }
    if (request.tab && !sheet.sheetTitles.includes(request.tab)) {
      throw refuseGoogle(
        'GOOGLE_BAD_RANGE',
        `${request.tab} is no tab of this spreadsheet: its tabs are ${sheet.sheetTitles.join(', ')}. Nothing was read.`,
      );
    }
    const read = await readValues(args, spreadsheetId, boundedRange(target, limit));
    const rows = read.values.slice(0, limit);
    const raw = rows
      .map((row) => row.map((cell) => String(cell ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t'))
      .join('\n');
    const text = scrubLogText(raw);
    return {
      spreadsheetId,
      title: sheet.title,
      range: read.range,
      tabs: sheet.sheetTitles,
      rowCount: rows.length,
      data: markUntrusted(text, { source: `Google Sheet ${sheet.title ?? spreadsheetId}` }),
      redacted: text !== raw,
      truncated: read.values.length > limit ? { returned: rows.length, limit } : null,
      readAs: clientEmailOf(args.serviceAccountJson),
    };
  } catch (err) {
    if (err instanceof RefusalError) throw err;
    return rethrow(err);
  }
}
