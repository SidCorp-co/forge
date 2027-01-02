// Every production act of one project, paged newest first and filterable (ISS-2418 c2), with the
// plain words a person reads for its door and its credential.

import {
  PRODUCTION_ACTS_PAGE,
  type ProductionActFacet,
  type ProductionActItem,
  type ProductionActsPage,
} from '@forge/contracts/org-activity';
import { type SQL, sql } from 'drizzle-orm';
import { TOKEN_HOLDER_PREFIXES } from '../credentials/pat-format.js';
import { db } from '../db/client.js';

const rowsOf = <T>(r: unknown) => [...(r as Iterable<T>)];

const EXACT_DOORS: Record<string, string> = {
  'testing-profile.write': 'Testing profile changed',
  'testing-profile.names-secret': 'Testing profile names a secret',
  'testing-profile.delete': 'Testing profile deleted',
  'secret.write': 'Secret stored',
  'secret.reveal': 'Secret revealed',
  'secret.sign-in-fields': 'Sign-in fields set',
  'secret.write-url': 'Secret write link made',
  'config.write': 'Project config changed',
  'preview.open': 'Preview opened',
  'coolify.env.set': 'Deploy variable set',
  'coolify.env.copy-from': 'Deploy variables copied',
  'coolify.file-mount.write': 'Deploy file written',
  'coolify.application.template': 'App made from template',
  'coolify.application.settings': 'App health check set',
  'coolify.backup.create': 'Backup scheduled',
  'coolify.backup.run': 'Backup taken',
  'coolify.backup.restore': 'Backup restored to scratch',
  'deploy.env.created': 'Deploy variable added',
  'deploy.env.updated': 'Deploy variable changed',
  'deploy.env.deleted': 'Deploy variable removed',
  'server.coolify.restart': 'App restarted',
  'server.coolify.deploy': 'App deployed',
  'server.coolify.list': 'Apps listed',
  'server.coolify.app': 'App read',
  'server.coolify.logs': 'App logs read',
  'server.coolify.envs': 'App variables read',
  'server.coolify.deployments': 'Deployments read',
};

const VARIABLE_ACTS: Record<string, string> = {
  'adding a variable': 'Variable added',
  'changing a variable': 'Variable changed',
  'deleting a variable': 'Variable deleted',
  'merging into a variable': 'Variable merged',
  'deciding a variable proposal': 'Variable proposal decided',
};

const ACT_WORDS: Record<string, string> = {
  read: 'read',
  write: 'operated',
  configure: 'configured',
};

const sentence = (words: string) => {
  const s = words
    .replace(/[._:-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

export function doorLabelOf(door: string): string {
  const exact = EXACT_DOORS[door];
  if (exact) return exact;
  if (door.startsWith('variables:')) {
    const act = door.slice('variables:'.length).trim();
    return VARIABLE_ACTS[act] ?? `Variables: ${act}`;
  }
  const [kind = '', act = '', ...rest] = door.split('.');
  const word = ACT_WORDS[act];
  if (rest.length === 0 && word) return `${sentence(kind)} ${word}`;
  return sentence(door);
}

const HOLDER_WORDS: Record<string, string> = {
  session: 'Session token',
  assistant: 'Assistant token',
  box: 'Box token',
  checkout: 'Checkout token',
  sandbox: 'Sandbox token',
  steward: 'Steward token',
  'mcp-client': 'MCP client token',
};

export function credentialLabelOf(name: string | null, device: string | null): string | null {
  if (!name) return null;
  const holder = TOKEN_HOLDER_PREFIXES.find(([prefix]) => name.startsWith(prefix))?.[1];
  if (!holder) return name;
  const words = HOLDER_WORDS[holder] ?? sentence(`${holder} token`);
  return device ? `${words} · ${device}` : words;
}

export interface ProductionActsQuery {
  limit?: number;
  before?: { at: string; id: string } | null;
  door?: string | undefined;
  resource?: string | undefined;
  actor?: string | undefined;
}

export const CURSOR = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)~([0-9a-f-]{36})$/i;

export function cursorOf(raw: string): { at: string; id: string } | null {
  const [, at, id] = CURSOR.exec(raw) ?? [];
  return at && id ? { at, id } : null;
}

interface ActRow {
  id: string;
  cursor_at: string;
  actor_id: string | null;
  actor: string | null;
  agency: string;
  token_id: string | null;
  token_name: string | null;
  device_name: string | null;
  act: ProductionActItem['act'];
  door: string;
  resource_kind: string;
  resource_name: string | null;
  seat: string | null;
  run_id: string | null;
}

const ACTOR_NAME = sql`COALESCE(NULLIF(u.display_name, ''), NULLIF(split_part(u.email, '@', 1), ''))`;

function filtersOf(projectId: string, q: ProductionActsQuery): SQL {
  const parts: SQL[] = [sql`a.project_id = ${projectId}::uuid`];
  if (q.door) parts.push(sql`a.door = ${q.door}`);
  if (q.resource)
    parts.push(sql`(a.resource_kind = ${q.resource} OR a.resource_name = ${q.resource})`);
  if (q.actor) parts.push(sql`a.actor_id = ${q.actor}::uuid`);
  return sql.join(parts, sql` AND `);
}

async function facetsOf(projectId: string): Promise<ProductionActsPage['facets']> {
  const [doors, resources, actors] = await Promise.all([
    db.execute(sql`SELECT a.door AS value, count(*)::int AS n FROM production_acts a
      WHERE a.project_id = ${projectId}::uuid GROUP BY a.door ORDER BY n DESC, value LIMIT 100`),
    db.execute(sql`SELECT a.resource_kind AS kind, a.resource_name AS name, count(*)::int AS n
      FROM production_acts a WHERE a.project_id = ${projectId}::uuid
      GROUP BY a.resource_kind, a.resource_name ORDER BY n DESC, kind, name LIMIT 100`),
    db.execute(sql`SELECT a.actor_id::text AS value, ${ACTOR_NAME} AS label, count(*)::int AS n
      FROM production_acts a LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.project_id = ${projectId}::uuid AND a.actor_id IS NOT NULL
      GROUP BY a.actor_id, u.display_name, u.email ORDER BY n DESC LIMIT 100`),
  ]);
  const byResource = new Map<string, ProductionActFacet>();
  for (const r of rowsOf<{ kind: string; name: string | null; n: number }>(resources)) {
    const value = r.name ?? r.kind;
    const held = byResource.get(value);
    if (held) held.n += r.n;
    else byResource.set(value, { value, label: r.name ? `${r.kind} ${r.name}` : r.kind, n: r.n });
  }
  return {
    doors: rowsOf<{ value: string; n: number }>(doors).map((r) => ({
      value: r.value,
      label: doorLabelOf(r.value),
      n: r.n,
    })),
    resources: [...byResource.values()],
    actors: rowsOf<{ value: string; label: string | null; n: number }>(actors).map((r) => ({
      value: r.value,
      label: r.label ?? '—',
      n: r.n,
    })),
  };
}

export async function readProductionActs(
  projectId: string,
  q: ProductionActsQuery,
): Promise<ProductionActsPage> {
  const limit = q.limit ?? PRODUCTION_ACTS_PAGE;
  const where = filtersOf(projectId, q);
  const after = q.before
    ? sql`AND (a.at, a.id) < (${q.before.at}::timestamptz, ${q.before.id}::uuid)`
    : sql``;
  const [rows, counted, facets] = await Promise.all([
    db.execute(sql`
      SELECT a.id::text AS id,
             to_char(a.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
             a.actor_id::text AS actor_id, ${ACTOR_NAME} AS actor, a.agency,
             a.token_id::text AS token_id, t.name AS token_name, d.name AS device_name,
             a.act, a.door, a.resource_kind, a.resource_name, a.seat, a.run_id
        FROM production_acts a
        LEFT JOIN users u ON u.id = a.actor_id
        LEFT JOIN personal_access_tokens t ON t.id = a.token_id
        LEFT JOIN devices d ON d.id = t.device_id
       WHERE ${where} ${after}
       ORDER BY a.at DESC, a.id DESC
       LIMIT ${limit + 1}`),
    db.execute(sql`SELECT count(*)::int AS n FROM production_acts a WHERE ${where}`),
    facetsOf(projectId),
  ]);
  const acts = rowsOf<ActRow>(rows);
  const page = acts.slice(0, limit);
  const last = page.at(-1);
  return {
    projectId,
    total: rowsOf<{ n: number }>(counted)[0]?.n ?? 0,
    items: page.map((r) => ({
      id: r.id,
      at: r.cursor_at,
      actor: r.actor,
      actorId: r.actor_id,
      agency: r.agency,
      credential: r.token_id
        ? { id: r.token_id, label: credentialLabelOf(r.token_name, r.device_name) }
        : null,
      act: r.act,
      door: r.door,
      doorLabel: doorLabelOf(r.door),
      resource: { kind: r.resource_kind, name: r.resource_name },
      seat: r.seat,
      runId: r.run_id,
    })),
    next: acts.length > limit && last ? `${last.cursor_at}~${last.id}` : null,
    facets,
  };
}
