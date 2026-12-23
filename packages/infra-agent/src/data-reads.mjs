// The typed reads of a project's own production store (ISS-1847, REQ-126 BC-10): a site's status, a
// site's orders and the system-alerts log, asked for by name. An order carries a read's name and typed
// fields, never SQL: the one SELECT each name stands for is written here, its values are bound, and it
// runs inside the app the project already owns, over that app's own connection, in a read-only
// transaction. No database role, credential or client is added, and nothing about the connection is
// printed: a failure answers its class and code, never its message.

import { podAt } from './k8s-guard.mjs';
import { AgentRefusal, paramsOf, targetAllowed } from './params.mjs';

const ROWS = { most: 20, usual: 10 };
const RESULT_MAX = 3800;
const SITE_ID = /^[1-9][0-9]{0,18}$/;
const TAKES = { read: ['dataRead', true], site: ['site', false], state: ['alertState', false], limit: ['rows', false] };

const siteId = (read, site) => {
  if (site === undefined || SITE_ID.test(site)) return site;
  throw new AgentRefusal('AGENT_PARAM_INVALID', `${read} takes a site's id in "site", a whole number, not its name`);
};

/** What each read runs: `sql` closed by its row limit, `?` for every value. Customers, amounts, tokens and an alert's context are never selected. */
export const DATA_READS = {
  site_status: {
    needs: ['site'],
    refuses: ['state'],
    bind: ({ site }) => {
      const id = SITE_ID.test(site) ? site : '0';
      const like = `%${site.replace(/[\\%_]/g, '\\$&')}%`;
      return [id, like, id];
    },
    sql: `SELECT s.id, s.site_name AS site, p.name AS platform,
 CASE s.status WHEN 0 THEN 'Live' WHEN 1 THEN 'Suspended' ELSE CONCAT('unlisted ', s.status) END AS status,
 CASE s.is_active WHEN 0 THEN 'yes' ELSE 'no' END AS active, s.updated_at AS changed
 FROM sites s LEFT JOIN platforms p ON p.id = s.platform_id
 WHERE s.deleted_at IS NULL AND (s.id = ? OR s.site_name LIKE ?)
 ORDER BY s.id = ? DESC, s.site_name, s.id`,
  },
  site_orders: {
    needs: ['site'],
    refuses: ['state'],
    // a status row is one of several models' and is told apart by its type
    bind: ({ site }) => ['App\\Models\\OrderStatus', siteId('site_orders', site)],
    sql: `SELECT o.id, o.origin_order_id AS origin, o.reference_id AS reference,
 COALESCE((SELECT st.name FROM statuses st WHERE st.model_valuable_type = ? AND st.model_valuable_id = o.order_status_id AND st.deleted_at IS NULL LIMIT 1), CONCAT('unlisted ', o.order_status_id)) AS status,
 o.date_created AS created, o.date_modified AS modified, o.date_shipped AS shipped
 FROM orders o
 WHERE o.site_id = ? AND o.deleted_at IS NULL
 ORDER BY o.id DESC`,
  },
  system_alerts: {
    needs: [],
    refuses: [],
    bind: ({ site, state }) => {
      const id = siteId('system_alerts', site) ?? '';
      return [state ?? 'open', id, id];
    },
    sql: `SELECT a.id, a.code, a.title,
 CASE a.severity WHEN 1 THEN 'info' WHEN 2 THEN 'warning' WHEN 3 THEN 'critical' ELSE CONCAT('unlisted ', a.severity) END AS severity,
 CONCAT(a.subject_type, ' ', a.subject_id) AS subject, a.occurrence_count AS times,
 a.first_seen_at AS first_seen, a.last_seen_at AS last_seen, a.resolved_at AS resolved, a.muted_until
 FROM system_alerts a
 WHERE (? = 'all' OR a.resolved_at IS NULL) AND (? = '' OR (a.subject_type = 'site' AND a.subject_id = ?))
 ORDER BY a.last_seen_at DESC, a.id DESC`,
  },
};

const WRITES = /\b(?:insert|update|delete|replace|merge|upsert|alter|create|drop|truncate|rename|grant|revoke|set|call|do|load|lock|unlock|into|for\s+update|for\s+share|handler|execute|prepare)\b/i;

/** Refuses a statement that is not one plain SELECT: the guard over this file's own table, so a read added wrong never runs. */
export function assertReadOnly(name, sql) {
  const bare = sql.replace(/'[^']*'/g, "''");
  if (!/^\s*select\s/i.test(bare) || /;|--|#|\/\*/.test(bare) || WRITES.test(bare)) {
    throw new AgentRefusal('AGENT_DATA_READ_NOT_READ_ONLY', `${name} is not one plain SELECT, so it was not run`);
  }
  return sql;
}

// Boots the app as its own console does and reads through the connection it already uses. The read-only
// transaction is the database's own bar: a write inside it is refused by the server, whatever its rights.
const PROGRAM = `ini_set('display_errors','0');
try {
  $a = json_decode($argv[1], true, 8, JSON_THROW_ON_ERROR);
  require 'vendor/autoload.php';
  $app = require 'bootstrap/app.php';
  $app->make('Illuminate\\\\Contracts\\\\Console\\\\Kernel')->bootstrap();
  $pdo = $app->make('db')->connection()->getPdo();
  $pdo->exec('START TRANSACTION READ ONLY');
  $q = $pdo->prepare($a['sql']);
  $q->execute($a['values']);
  $rows = $q->fetchAll(PDO::FETCH_ASSOC);
  $pdo->exec('ROLLBACK');
  echo "\\nFORGE_ROWS ", json_encode($rows, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE), "\\n";
} catch (Throwable $e) {
  echo "\\nFORGE_FAILED ", get_class($e), ' ', preg_replace('/[^A-Za-z0-9]/', '', (string) $e->getCode()), "\\n";
  exit(3);
}`;

const cell = (v) => (v === null || v === '' ? 'none' : String(v).replace(/\s+/g, ' ').trim());
const lineOf = (row) => Object.entries(row).map(([k, v]) => `${k}: ${cell(v)}`).join('; ');

/** The rows as lines under a summary, cut at a whole row where they would pass the report's limit. */
function told(read, rows, limit) {
  const lines = rows.slice(0, limit).map(lineOf);
  const head = (n) => `${read}: ${n} row(s)${rows.length > n ? ', more were left out; narrow the read or raise its limit' : ''}`;
  while (lines.length && [head(lines.length), ...lines].join('\n').length > RESULT_MAX) lines.pop();
  return [head(lines.length), ...lines].join('\n');
}

/** The config's `dataReads`: which of the listed workloads holds the app, and its container. */
export function dataReadsFault(value, targets) {
  if (value === undefined) return null;
  const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : [];
  if (keys.length !== 2 || typeof value.target !== 'string' || typeof value.container !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(value.container)) {
    return 'is { "target": "<one of its targets>", "container": "<the container that runs the app>" }, whose own database connection the typed reads use';
  }
  return (targets ?? []).includes(value.target) ? null : `names ${value.target}, which is not one of its targets (${(targets ?? []).join(', ')})`;
}

/** One typed read, run through `exec(pod, container, argv)` in a pod the declared workload owns. */
export async function dataRead(ctx, { podsOf, exec }) {
  const { read } = ctx.params;
  const held = Object.hasOwn(DATA_READS, String(read)) ? DATA_READS[read] : null;
  if (!held) {
    throw new AgentRefusal('AGENT_DATA_READ_UNLISTED', `a data read is one of ${Object.keys(DATA_READS).join(', ')}; SQL, a write and any other read are not run`);
  }
  const p = paramsOf('data_read', ctx.params, TAKES);
  for (const key of held.needs) if (p[key] === undefined) throw new AgentRefusal('AGENT_PARAM_INVALID', `${read} needs "${key}"`);
  for (const key of held.refuses) if (p[key] !== undefined) throw new AgentRefusal('AGENT_PARAM_UNKNOWN', `${read} takes no "${key}"`);
  const app = ctx.server.dataReads;
  if (!app) {
    throw new AgentRefusal('AGENT_DATA_READS_UNDECLARED', `${ctx.server.service ?? ctx.server.name} declares no "dataReads" in this agent's config, so no app is named to read through; the host's operator adds { "target", "container" } to it`);
  }
  const limit = p.limit ?? ROWS.usual;
  // one row over the limit says whether more exist
  const sql = `${assertReadOnly(read, held.sql)}\n LIMIT ${Math.min(limit, ROWS.most) + 1}`;
  const values = held.bind(p);
  const pod = podAt(app.target, await podsOf(ctx, targetAllowed(ctx.server, app.target)));
  const r = await exec(pod, app.container, ['php', '-r', PROGRAM, '--', JSON.stringify({ sql, values })]);
  const out = r.stdout.split('\n');
  const rows = out.find((l) => l.startsWith('FORGE_ROWS '));
  if (r.code === 0 && !r.timedOut && rows) return { ok: true, result: told(read, JSON.parse(rows.slice(11)), limit) };
  const why = out.find((l) => /^FORGE_FAILED [A-Za-z0-9_\\]+ [A-Za-z0-9]*$/.test(l))?.slice(13).trim();
  return {
    ok: false,
    result: `AGENT_DATA_READ_FAILED: ${read} did not answer: ${r.timedOut ? 'timed out' : why ? `the app raised ${why}` : `the app's container exited ${r.code}`}`,
  };
}
