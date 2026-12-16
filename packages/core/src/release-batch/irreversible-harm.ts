// Before a release ships, only harm that cannot be undone is checked, by reading what it changes and
// never by waiting for live traffic (ISS-1638, owner 2026-12-06, REQ-122 BC-14): a secret that would
// leak, a movement of money, data destroyed. A destructive migration keeps a pre-deploy dry run
// against a copy, and the check says so by name. Auth, permissions and what Babo says are NOT here:
// they are watches over what Forge logs after the ship. The reader is a tool a release run calls with
// the change it ships; core runs no step on its behalf.

import { TEST_PATH } from '../lessons/index.js';

// 'test-literal' is graded below a leaked secret and never blocks: a test file's generic credential
// literal is most often a fixture, so it is named for a person to check by eye (ISS-1658).
export type HarmKind = 'leaked-secret' | 'test-literal' | 'money-movement' | 'destructive-data';

/** Whether a harm stops a ship; a test literal is only named. */
export const harmBlocks = (h: Harm) => h.kind !== 'test-literal';

export interface HarmFile {
  path: string;
  content: string;
}

export interface Harm {
  kind: HarmKind;
  path: string;
  line: number;
  why: string;
}

const GENERIC_LITERAL = 'a credential assigned to a literal';
const PRIVATE_KEY = 'a private key';
// A key's body is a long base64 run after its armour; a test asserting a private key is REFUSED
// carries placeholder bodies ("abc"), which are no key material (FB-1150).
const KEY_BODY = /[A-Za-z0-9+/=]{64,}/;

const SECRETS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, PRIVATE_KEY],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS access key id'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/, 'a GitHub token'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/, 'a Slack token'],
  [/\bsk-[A-Za-z0-9]{24,}\b/, 'an API secret key'],
  [
    /(?:api[_-]?key|secret|token|password)\s*[:=]\s*['"][A-Za-z0-9/+_=-]{20,}['"]/i,
    GENERIC_LITERAL,
  ],
];

const MONEY =
  /\b(?:transfers|payouts|charges|refunds|paymentIntents)\.(?:create|capture)\s*\(|\.capture\(\s*\)|\bsendPayment\s*\(|\bdisburse\w*\s*\(/;

const DESTRUCTIVE_SQL: Array<[RegExp, string]> = [
  [/\bDROP\s+(?:TABLE|COLUMN|SCHEMA|DATABASE)\b/i, 'drops a table, column or schema'],
  [/\bTRUNCATE\b/i, 'truncates a table'],
  [/\bDELETE\s+FROM\s+(?:"?\w+"?\.)?"?\w+"?\s*(?:;|$)/im, 'deletes every row of a table'],
  [/\bALTER\s+TABLE\b[^;]*\bALTER\s+COLUMN\b[^;]*\bTYPE\b/i, 'rewrites a column type'],
  [
    /\bUPDATE\s+(?:"?\w+"?\.)?"?\w+"?\s+SET\b(?![^;]*\bWHERE\b)[^;]*;/i,
    'rewrites every row of a table',
  ],
];

const isMigration = (path: string) => /(^|\/)migrations?\/[^/]*\.sql$/i.test(path);

// A comment states no statement (`-- ROLLBACK: DROP TABLE x;` is a note): blank it, keeping every
// newline so a harm's line number still points at the file.
const withoutSqlComments = (sql: string) =>
  sql
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/--[^\n]*/g, (c) => ' '.repeat(c.length));

/** What the change would do that cannot be undone. Pure. */
export function irreversibleHarmIn(files: readonly HarmFile[]): Harm[] {
  const out: Harm[] = [];
  for (const f of files) {
    const lines = f.content.split('\n');
    lines.forEach((text, i) => {
      for (const [re, what] of SECRETS) {
        if (!re.test(text)) continue;
        const bodyless =
          what === PRIVATE_KEY && !KEY_BODY.test(lines.slice(i, i + 4).join('\n'));
        if ((what === GENERIC_LITERAL || bodyless) && TEST_PATH.test(f.path)) {
          out.push({
            kind: 'test-literal',
            path: f.path,
            line: i + 1,
            why: `${what} in a test file${bodyless ? ' with no key body' : ''}: a test literal, check by eye whether it is a real secret`,
          });
        } else {
          out.push({
            kind: 'leaked-secret',
            path: f.path,
            line: i + 1,
            why: `${what} is written into the change`,
          });
        }
      }
      if (!isMigration(f.path) && MONEY.test(text)) {
        out.push({
          kind: 'money-movement',
          path: f.path,
          line: i + 1,
          why: 'a call that moves money',
        });
      }
    });
    if (isMigration(f.path)) {
      const sql = withoutSqlComments(f.content);
      for (const [re, what] of DESTRUCTIVE_SQL) {
        const m = re.exec(sql);
        if (m) {
          const line = sql.slice(0, m.index).split('\n').length;
          out.push({
            kind: 'destructive-data',
            path: f.path,
            line,
            why: `the migration ${what}: run it first against a copy of the data, before the deploy`,
          });
        }
      }
    }
  }
  return out;
}
