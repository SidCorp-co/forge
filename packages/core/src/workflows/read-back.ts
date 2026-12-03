import { SUPPORT_WORKFLOW_WHY_MAX } from '@forge/contracts/support-workflow';
import { HTTPException } from 'hono/http-exception';
import { envelopeOf } from '../lib/write-envelope.js';
import { isRecord } from '../project-config/index.js';
import type { WorkflowRefusal } from './rules.js';

export interface IgnoredField {
  path: string;
  detail: string;
}

type ReadBack =
  | {
      ok: true;
      baseRevision: number | null;
      document: unknown;
      ignored: IgnoredField[];
      /** The issue a write that proposes the design again is drawn under, by key or uuid. */
      issue?: string;
      /** Why the writer changed the design, kept on the revision beside who and when; absent, none is kept. */
      why?: string;
    }
  | { ok: false; refusals: WorkflowRefusal[] };

/**
 * What a PUT answers under `ignored`: the fields its read-back dropped, then the `issue` it named
 * where the write drew no revision under it (`service.ts:updateWorkflow`'s `issueUnused`).
 */
export function ignoredByWrite(
  readBack: readonly IgnoredField[],
  issueUnused: string | undefined,
): IgnoredField[] {
  return issueUnused === undefined
    ? [...readBack]
    : [...readBack, { path: '/issue', detail: issueUnused }];
}

// what GET /api/projects/:id/workflows/:workflow wraps around the document, and stamps inside it
const BODY_FIELDS = ['revision', 'writer', 'writerName', 'design'] as const;
const STAMP_FIELDS = ['id', 'createdAt', 'updatedAt'] as const;

const shapeError = (message: string) =>
  new HTTPException(400, { message, cause: { code: 'CONFIG_WRITE_SHAPE' } });

/**
 * A create body is `{ baseRevision, document }`: the document's stamps are the server's, which
 * assigns them on the insert, so one sent is dropped and listed under `ignored` as a PUT lists it
 * (REQ-78 BC-3: the served schema shows them, and a create from it is accepted).
 */
export function createBodyOf(raw: unknown): {
  baseRevision: number | null;
  document: unknown;
  ignored: IgnoredField[];
} {
  const { baseRevision, document } = envelopeOf(raw);
  if (!isRecord(document)) return { baseRevision, document, ignored: [] };
  const stripped: Record<string, unknown> = { ...document };
  const ignored: IgnoredField[] = [];
  for (const key of STAMP_FIELDS) {
    if (!(key in stripped)) continue;
    delete stripped[key];
    ignored.push({ path: `/document/${key}`, detail: 'owned by the server and set on the create' });
  }
  return { baseRevision, document: stripped, ignored };
}

/**
 * A PUT body is `{ baseRevision, document, issue?, why? }`, and what GET returned is accepted as it stands: the
 * fields the server owns are dropped and reported, and `revision` is the base when no
 * `baseRevision` is sent.
 */
export function readBackOf(raw: unknown, workflowId: string): ReadBack {
  if (!isRecord(raw)) return { ok: true, ...envelopeOf(raw), ignored: [] };
  const ignored: IgnoredField[] = [];
  const body: Record<string, unknown> = { ...raw };
  for (const key of BODY_FIELDS) {
    if (!(key in body)) continue;
    delete body[key];
    ignored.push({
      path: `/${key}`,
      detail:
        key === 'revision'
          ? 'the revision the document was read at; it is the base when baseRevision is not sent'
          : 'owned by the server and set on every write',
    });
  }
  if ('revision' in raw) {
    if (!('baseRevision' in raw)) body.baseRevision = raw.revision;
    else if (raw.baseRevision !== raw.revision) {
      throw shapeError(
        `revision ${JSON.stringify(raw.revision)} and baseRevision ${JSON.stringify(raw.baseRevision)} disagree; send the one revision this write was read at`,
      );
    }
  }
  let issue: string | undefined;
  if ('issue' in body) {
    if (typeof body.issue !== 'string' || !body.issue.trim() || body.issue.length > 200) {
      throw shapeError(
        'issue must be the key or uuid of the issue this write is drawn under, a non-empty string of at most 200 characters',
      );
    }
    issue = body.issue.trim();
    delete body.issue;
  }
  let why: string | undefined;
  if ('why' in body) {
    if (
      typeof body.why !== 'string' ||
      !body.why.trim() ||
      body.why.trim().length > SUPPORT_WORKFLOW_WHY_MAX
    ) {
      throw shapeError(
        `why must be one line saying why the design changes, a non-empty string of at most ${SUPPORT_WORKFLOW_WHY_MAX} characters; leave it out to say none`,
      );
    }
    why = body.why.trim();
    delete body.why;
  }
  const document = body.document;
  if (isRecord(document)) {
    const stripped: Record<string, unknown> = { ...document };
    for (const key of STAMP_FIELDS) {
      if (!(key in stripped)) continue;
      if (key === 'id' && stripped.id !== workflowId) {
        return {
          ok: false,
          refusals: [
            {
              code: 'WORKFLOW_IDENTITY_IMMUTABLE',
              path: '/document/id',
              detail: `the document names workflow ${JSON.stringify(stripped.id)}, and this write is to ${workflowId}; a workflow keeps its id, and a document read from another workflow is written to that one.`,
            },
          ],
        };
      }
      delete stripped[key];
      ignored.push({
        path: `/document/${key}`,
        detail: 'owned by the server and set on every write',
      });
    }
    body.document = stripped;
  }
  return {
    ok: true,
    ...envelopeOf(body),
    ignored,
    ...(issue ? { issue } : {}),
    ...(why ? { why } : {}),
  };
}
