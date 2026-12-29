import { pgErrorCode } from '../lib/db-errors.js';
import { RefusalError } from '../lib/refusal.js';
import { reasonOf, refusalCodeOf, type UnclosedIssue } from './refuse.js';

export const CLOSE_WRITE_FAILED = 'RELEASE_CLOSE_WRITE_FAILED';

const FAILURE_LINE_MAX = 240;

// drizzle's "Failed query" wrapper carries the statement and its bound params; its cause is Postgres's own line
export function unclosedOf(id: string, err: unknown): UnclosedIssue {
  if (err instanceof RefusalError) return { id, reason: reasonOf(err), code: refusalCodeOf(err) };
  const cause = (err as { cause?: unknown } | null)?.cause;
  const source = cause instanceof Error ? cause : err;
  const message = source instanceof Error ? source.message : String(source);
  const line = message.startsWith('Failed query:') ? 'the database refused the write' : message;
  const sqlState = pgErrorCode(err);
  const first = (line.split('\n')[0] ?? '').trim().slice(0, FAILURE_LINE_MAX);
  return {
    id,
    code: CLOSE_WRITE_FAILED,
    reason: `The close could not be written: ${first}${sqlState ? ` (SQLSTATE ${sqlState})` : ''}.`,
  };
}
