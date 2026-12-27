import { monitoringRefusalCode } from '@forge/contracts/monitoring';
import type { ProjectConfigRefusalCode } from '@forge/contracts/project-config';
import { releaseCutoffRefusalCode } from '@forge/contracts/release-cutoff';
import { securityRefusalCode } from '@forge/contracts/security';
import { TIER_POLICY_SLUG } from '@forge/contracts/tiers';
import type { z } from 'zod';
import { jsonPointer as pointer } from '../lib/refusal.js';
import { TOOL_PATTERN } from './policy-schema.js';
import type { ConfigRefusal } from './rules.js';

const ROLLBACK_RETIRED =
  'rollback is retired: a release is never undone. A deploy that breaks health, smoke or Sentry within about ten minutes opens an urgent hotfix issue and is repaired forward (ISS-1682). Drop the key.';

const TIERS_MOVED = `tiers is no key of the policy document: which resource is which tier and what each tier allows is the project's \`${TIER_POLICY_SLUG}\` text, whose edits are versioned, activated in one step and rolled back in one call. Write it with PUT /api/projects/:id/teaching/${TIER_POLICY_SLUG}, then activate the snapshot it answers. Drop the key.`;

export interface ApiRefusal extends Omit<ConfigRefusal, 'code'> {
  code: ProjectConfigRefusalCode;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; refusals: ApiRefusal[] };

export { pointer };

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The keys a read serves and the write refuses: in the read's shape, not in the write's. */
function serverOwnedKeys(write: unknown, read: unknown): ReadonlySet<string> {
  const keysOf = (schema: unknown): string[] => {
    const shape = (schema as { shape?: Record<string, unknown> } | undefined)?.shape;
    return shape ? Object.keys(shape) : [];
  };
  const written = new Set(keysOf(write));
  return new Set(keysOf(read).filter((k) => !written.has(k)));
}

function issueRefusals(
  issue: z.core.$ZodIssue,
  version: unknown,
  owned: ReadonlySet<string>,
  what: string,
): ApiRefusal[] {
  if (issue.code === 'unrecognized_keys') {
    return issue.keys.map((key): ApiRefusal => {
      if (key === 'rollback' && (issue.path.length === 0 || issue.path[0] === 'target')) {
        return {
          code: 'ROLLBACK_RETIRED',
          path: pointer([...issue.path, key]),
          detail: ROLLBACK_RETIRED,
        };
      }
      if (key === 'tiers' && issue.path.length === 0 && what === 'policy') {
        return {
          code: 'TIERS_ACTIVATED_THROUGH_THEIR_DOOR',
          path: pointer([key]),
          detail: TIERS_MOVED,
        };
      }
      if (issue.path.length === 0 && owned.has(key)) {
        return {
          code: 'UNKNOWN_KEY',
          path: pointer([key]),
          detail: `"${key}" is server-owned: the read serves it and the write never takes it. Drop it and send the rest back.`,
        };
      }
      return {
        code: 'UNKNOWN_KEY',
        path: pointer([...issue.path, key]),
        detail: `"${key}" is not a key of this document; ${
          typeof version === 'number' ? `version ${version}` : 'a version'
        } refuses keys it does not define.`,
      };
    });
  }
  if (issue.code === 'invalid_format' && issue.pattern === String(TOOL_PATTERN)) {
    return [
      {
        code: 'TOOL_PATTERN_INVALID',
        path: pointer(issue.path),
        detail:
          'not a tool pattern the runner can deny: a built-in tool name (`Bash`), optionally with a specifier (`Bash(git push:*)`), or an MCP server or tool (`mcp__forge__forge_call`, `mcp__playwright__*`).',
      },
    ];
  }
  // REQ-71 BC-13: a release trigger is refused by its own name, an unknown one apart
  const cutoff = releaseCutoffRefusalCode(issue);
  // ISS-1225: a monitoring binding's rule of a kind outside the closed set
  const kind = monitoringRefusalCode(issue);
  const check = securityRefusalCode(issue);
  return [
    {
      code: cutoff ?? kind ?? check ?? 'SCHEMA_VIOLATION',
      path: pointer(issue.path),
      detail: issue.message,
    },
  ];
}

export function parseVersionedDocument<T>(
  schema: z.ZodType<T>,
  raw: unknown,
  what: string,
  versions: readonly number[] = [1],
  served?: z.ZodType,
): Parsed<T> {
  if (!isRecord(raw)) {
    return {
      ok: false,
      refusals: [
        {
          code: 'SCHEMA_VIOLATION',
          path: '',
          detail: `the ${what} document must be a JSON object`,
        },
      ],
    };
  }
  if ('version' in raw && !versions.includes(raw.version as number)) {
    return {
      ok: false,
      refusals: [
        {
          code: 'VERSION_UNSUPPORTED',
          path: '/version',
          detail: `version ${JSON.stringify(raw.version)} is not supported; core reads ${what} documents at version ${versions.join(' or ')} only, and moving versions is a migration.`,
        },
      ],
    };
  }
  const result = schema.safeParse(raw);
  if (result.success) return { ok: true, value: result.data };
  const owned = serverOwnedKeys(schema, served);
  return {
    ok: false,
    refusals: result.error.issues.flatMap((i) => issueRefusals(i, raw.version, owned, what)),
  };
}

export function staleBase(baseRevision: number | null, storedRevision: number | null): ApiRefusal {
  const stored = storedRevision === null ? 'nothing (never written)' : `revision ${storedRevision}`;
  const base = baseRevision === null ? 'null (a first write)' : `revision ${baseRevision}`;
  return {
    code: 'STALE_BASE',
    path: '/baseRevision',
    detail: `this write was based on ${base}, and the store holds ${stored}. Read it again and reapply the change; nothing was written.`,
  };
}

export function withDocumentlessAct(
  refused: { ok: false; refusals: ApiRefusal[] },
  raw: unknown,
): { ok: false; refusals: ApiRefusal[] } {
  if (!isRecord(raw) || !isRecord(raw.source) || raw.source.type !== 'none') return refused;
  const act: ApiRefusal = {
    code: 'SCHEMA_VIOLATION',
    path: '',
    detail:
      'a project document is written whole (every part listed below), and a project with no repository records a delivery with no document at all: ' +
      'POST /api/issues/:id/merge naming the delivery in `landing` (or `note`), then record its release (POST /api/projects/:id/release-records), which closes it',
  };
  return { ok: false, refusals: [act, ...refused.refusals] };
}
