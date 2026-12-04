/**
 * The one scope this integration asks Google for: read-only (ISS-1575, owner 2026-12-04: Babo reads
 * Sheets, never writes them). A token minted here cannot change a sheet whatever a caller sends, and
 * `google-read-only.test.ts` goes red the day a second scope, a write route or a non-GET call appears.
 */
export const SHEETS_READONLY_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';

/** Every scope this integration may request. */
export const GOOGLE_SCOPES = [SHEETS_READONLY_SCOPE] as const;
