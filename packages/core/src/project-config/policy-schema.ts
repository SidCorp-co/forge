// The policy and testing-profile documents a project declares beside its project document.

import { REASON_LINE_MAX } from '@forge/contracts/comments';
import {
  AUTONOMOUS_DRIVER_STATUSES,
  ISSUE_TERMINAL_STATUSES,
} from '@forge/contracts/issue-machine';
import { MEMORY_NOTE_WINDOW_DAYS_MAX } from '@forge/contracts/memory';
import { SCHEMA_BASE } from '@forge/contracts/project-config';
import { SECRET_WRITE_HOURS_CEILING } from '@forge/contracts/support';
import { VARIABLE_REF } from '@forge/contracts/variables';
import { z } from 'zod';
import type { IssueStatus } from '../db/schema.js';
import { SHORT_NAME, sized, slug, unique } from './schema.js';

// The driver statuses minus the terminal ones, not every status: nothing dispatches at
// `awaiting_release` or past it.
export const POLICY_STATE_STATUSES: readonly IssueStatus[] = AUTONOMOUS_DRIVER_STATUSES.filter(
  (s) => !ISSUE_TERMINAL_STATUSES.includes(s),
);

function nonEmpty<T>(values: readonly T[]): [T, ...T[]] {
  const [first, ...rest] = values;
  // an empty list would emit a states object no policy can satisfy; refuse to load.
  if (first === undefined) {
    throw new Error(
      'project-config/policy-schema.ts: POLICY_STATE_STATUSES derived empty from AUTONOMOUS_DRIVER_STATUSES; a policy needs at least one dispatchable status.',
    );
  }
  return [first, ...rest];
}

const profileName = () => z.string().regex(SHORT_NAME);

// contract -> packages/runner/crates/runner-workspace/src/terminal.rs:job_argv — the grammar of
// one `--disallowed-tools` entry a job pane is started with: a built-in tool, optionally with a
// specifier (`Bash(git push:*)`), or an MCP server or tool (`mcp__forge__forge_call`, `mcp__x__*`).
export const TOOL_PATTERN =
  /^(?:[A-Z][A-Za-z0-9]*(?:\((?! )[^()\n]{1,200}(?<! )\))?|mcp__[A-Za-z0-9-][A-Za-z0-9_-]*(?<!_)(?:__\*)?)$/;

export const policyDocumentSchema = z.strictObject({
  $schema: z.literal(`${SCHEMA_BASE}/policy-v1.json`),
  version: z.literal(1),
  qa: z.enum(['self', 'independent']),
  intake: z.strictObject({ mode: z.enum(['auto', 'manual']) }),
  permissions: sized(
    z.record(
      profileName(),
      z.strictObject({
        deny: unique(z.array(z.string().max(220).regex(TOOL_PATTERN)).max(100)),
      }),
    ),
    { min: 1, max: 10 },
  ),
  states: sized(
    z.partialRecord(
      z.enum(nonEmpty(POLICY_STATE_STATUSES)),
      z.strictObject({
        model: z.enum(['opus', 'sonnet', 'haiku', 'fable']),
        permissions: profileName(),
      }),
    ),
    { min: 1 },
  ),
  // How many days a note naming no issue lives without a check, and how long a check keeps a memory
  // hit `verified`; absent, `MEMORY_NOTE_WINDOW_DAYS` (ISS-1063).
  memory: z
    .strictObject({ noteWindowDays: z.number().int().min(1).max(MEMORY_NOTE_WINDOW_DAYS_MAX) })
    .optional(),
  secrets: z
    .strictObject({ writeMaxHours: z.number().int().min(1).max(SECRET_WRITE_HOURS_CEILING) })
    .optional(),
});

export type PolicyDocument = z.infer<typeof policyDocumentSchema>;

const secretRef = () => z.string().regex(/^secret:\/\/[a-z][a-z0-9-]{0,62}\/[a-z][a-z0-9-]{0,62}$/);
// a service's credential may instead name a stored variable, so DB and S3 credentials exist once (REQ-80 BC-7)
const credentialRef = () => z.union([secretRef(), z.string().regex(VARIABLE_REF)]);

export const testingProfileSchema = z.strictObject({
  $schema: z.literal(`${SCHEMA_BASE}/testing-profile-v1.json`),
  version: z.literal(1),
  id: slug(),
  actors: sized(
    z.record(
      z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/),
      z.strictObject({
        role: z.enum([
          'deployment-admin',
          'org-owner',
          'org-admin',
          'org-member',
          'project-admin',
          'project-member',
          'viewer',
        ]),
        credential: secretRef(),
        scope: unique(z.array(slug())).optional(),
        signIn: z
          .strictObject({
            loginRoute: z.string().min(1).max(300),
            email: z.string().min(1).max(254).optional(),
            username: z.string().min(1).max(254).optional(),
            login: z.string().min(1).max(254).optional(),
            identifier: z.string().min(1).max(254).optional(),
            loginAuth: z.literal('basic').optional(),
          })
          .optional(),
      }),
    ),
    { max: 20 },
  ),
  services: sized(
    z.record(
      z.string().regex(SHORT_NAME),
      z.strictObject({
        access: z.enum(['readonly', 'readwrite']),
        credential: credentialRef(),
        endpoint: z.string().min(1).max(300).optional(),
      }),
    ),
    { max: 20 },
  ),
  limits: unique(
    z.array(z.strictObject({ id: slug(), note: z.string().min(1).max(REASON_LINE_MAX) })).max(30),
  ),
  check: z
    .strictObject({
      route: z
        .string()
        .regex(
          /^(?:(?:GET|POST|HEAD) )?\/\S{0,299}$/,
          'a path on the judged deployment answering 2xx only when signed in, optionally led by GET, POST or HEAD',
        ),
    })
    .optional(),
  csrf: z
    .strictObject({
      cookie: z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/, 'a cookie name'),
      header: z.string().regex(/^[A-Za-z][A-Za-z0-9-]{0,63}$/, 'a header name'),
    })
    .optional(),
});

export type TestingProfile = z.infer<typeof testingProfileSchema>;
