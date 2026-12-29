// ISS-2371: a red passed as debt, recorded by hand, or no passing record at its head classed is the issue's own.
import { MERGE_CHECK_RECORD } from '@forge/contracts/merge-check';
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { listRecordEvents } from './record-events/store.js';

export interface OwnTestCheck {
  name: string;
  result: string;
  headSha: string;
  via: string;
  files: readonly string[];
}

type Fields = readonly { key: string; value: string }[];

export function passingRecordAt(
  records: readonly { fields: Fields }[],
  head: string,
): Fields | null {
  const at = records.filter((r) => {
    const field = (key: string) => r.fields.find((f) => f.key === key)?.value;
    return (
      field('check') === MERGE_CHECK_RECORD &&
      field('result') === 'pass' &&
      field('head')?.toLowerCase() === head.toLowerCase()
    );
  });
  return at.at(-1)?.fields ?? null;
}

function passedAsDebt(fields: Fields): Set<string> {
  const debts = fields.find((f) => f.key === 'debts')?.value ?? '';
  return new Set([...debts.matchAll(/red `([^`]+)` passed/g)].map((m) => m[1] as string));
}

function named(check: OwnTestCheck, record: Fields | null): string {
  const own = record?.find((f) => f.key === 'branch-red')?.value;
  if (own) return `\`${check.name}\`, ${own}`;
  const files = check.files.length
    ? `: ${check.files.slice(0, 5).join(', ')}${check.files.length > 5 ? `, +${check.files.length - 5} more` : ''}`
    : '';
  return `\`${check.name}\`${files}`;
}

export function ownReds(checks: readonly OwnTestCheck[], record: Fields | null): string[] {
  const debts = record ? passedAsDebt(record) : new Set<string>();
  const classified =
    record?.some((f) => f.key === 'base-red' || f.key === 'flaky') === true &&
    !record.some((f) => f.key === 'branch-red');
  return checks
    .filter((c) => c.result === 'fail')
    .filter(
      (c) =>
        !(
          c.via === 'merge-check' &&
          c.name === 'integration-tests' &&
          classified &&
          !debts.has(c.name)
        ),
    )
    .map((c) => named(c, record));
}

export async function ownTestHold(
  executor: Pick<Tx, 'select' | 'execute'>,
  issueId: string,
): Promise<string | null> {
  const rows = (await executor.execute(sql`
    WITH newest AS (
      SELECT head_sha, created_at FROM issue_check_runs
       WHERE issue_id = ${issueId}::uuid AND kind = 'tests'
       ORDER BY started_at DESC, created_at DESC LIMIT 1)
    SELECT c.name, c.result, c.head_sha, c.via, c.files FROM issue_check_runs c, newest n
     WHERE c.issue_id = ${issueId}::uuid AND c.kind = 'tests'
       AND c.head_sha = n.head_sha AND c.created_at = n.created_at
     ORDER BY c.started_at DESC`)) as unknown as Array<{
    name?: string;
    result?: string;
    head_sha?: string;
    via?: string;
    files?: unknown;
  }>;
  const checks: OwnTestCheck[] = (Array.isArray(rows) ? rows : []).map((r) => ({
    name: String(r.name ?? ''),
    result: String(r.result ?? ''),
    headSha: String(r.head_sha ?? ''),
    via: String(r.via ?? ''),
    files: Array.isArray(r.files) ? r.files.map(String) : [],
  }));
  const red = checks.filter((c) => c.result === 'fail');
  const head = red[0]?.headSha;
  if (!head) return null;
  const record = red.some((c) => c.via === 'merge-check')
    ? passingRecordAt(
        await listRecordEvents(
          issueId,
          { kinds: ['verification'], kernelOnly: true },
          executor as Tx,
        ),
        head,
      )
    : null;
  const own = ownReds(red, record);
  if (!own.length) return null;
  return `its own test is red at \`${head.slice(0, 12)}\` (${own.join('; ')}): fix it, or record it green at the build that ships (\`POST /api/issues/${issueId}/checks\`), and the close goes through`;
}
