// `forge_project`: how one project stands, what waits on the caller and the decisions recorded, for a
// product owner, BA or project manager working from an MCP client (ISS-1183, REQ-78 BC-8). Each action
// runs the assistant's own read unchanged (`forge_project_status`, `forge_needs_you`,
// `forge_decisions`), so what a product role reads here and what the chat and the dashboard say
// cannot disagree. Reached as the `project.*` actions through forge_call.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import { GOOGLE_SHEET_ROWS } from '@forge/contracts/integrations';
import { PROJECT_TOOL_READS } from '@forge/contracts/mcp-product';
import { PRODUCT_DEBT_GROUPS, PRODUCT_DEBT_LIMIT_DEFAULT } from '@forge/contracts/product-debt';
import { z } from 'zod';
import { forgeDecisionsTool } from '../comments/index.js';
import { forgeNeedsYouTool } from '../development/index.js';
import { readProjectSheet } from '../integrations/google/index.js';
import { RefusalError, requestRefusals } from '../lib/refusal.js';
import { type ContextScopedMcpToolFactory, sourceOf, zodToMcpSchema } from '../lib/tool.js';
import { onArg } from '../permissions/index.js';
import { forgeProjectStatusTool } from '../project-status/index.js';
import { readProductDebtList } from '../support/index.js';

const input = z.strictObject({
  action: z.enum(PROJECT_TOOL_READS),
  projectId: z.uuid(),
  days: z.number().int().min(1).max(365).optional().describe('status, decisions: the last n days'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('needs_you, decisions: at most n rows'),
  link: z
    .string()
    .min(1)
    .max(2000)
    .optional()
    .describe('sheet: the Sheet address as it was posted'),
  spreadsheetId: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('sheet: the id between /d/ and /edit'),
  tab: z.string().min(1).max(200).optional().describe('sheet: the tab'),
  range: z.string().min(1).max(500).optional().describe('sheet: an A1 range, Sheet1!A1:D50'),
  rows: z
    .number()
    .int()
    .min(1)
    .max(GOOGLE_SHEET_ROWS.max)
    .optional()
    .describe('sheet: at most n rows'),
  group: z.enum(PRODUCT_DEBT_GROUPS).optional().describe('product_debt: one group to page'),
  offset: z.number().int().min(0).optional().describe('product_debt: with group, skip n items'),
});

const SHAPE =
  '{ action, projectId, days?, limit?, link?, spreadsheetId?, tab?, range?, rows?, group?, offset? }';

const DESCRIPTION = `How one project stands, what waits on you and what was decided, read as the dashboard, Needs you and the Forge bot read them.
- status { projectId, days? }: how the project stands now: what is stuck, the decisions waiting on you, what shipped, work in flight, what members owe, requirements proven, the next release, what is late and the roadmap. Read it first for status, progress or what to do next.
- needs_you { projectId, limit? }: only the decisions waiting on you, each with its question, the recommended answer and why; \`notDecisions\` counts what else your Needs you list holds.
- decisions { projectId, days?, limit? }: the decisions recorded in the project, newest first, each on its issue, requirement, design or feedback item with the reason, who decided and when.
- product_debt { projectId, group?, offset?, limit? }: each item the project's product debt counts, in four groups (feedback and issues with no requirement, draft requirements, designs a landed issue changed since their last update, each with those issues), oldest first; a group's count is the status figure, and \`more.next\` reads the rest. The REST twin is GET /api/projects/:id/product-debt.
- sheet { projectId, link | spreadsheetId, tab?, range?, rows? }: the rows of a Google Sheet a person linked, read-only through core's service account, a tab and bounded range at a time. GOOGLE_SHEET_NOT_SHARED names the address to share it with; never ask a person to paste the rows. The REST twin is POST /api/projects/:id/integrations/google/sheet-reads.`;

/** When a product role reaches for the project reads (ISS-1251), from how product roles used them. */
const CARDS = {
  status: {
    purpose: 'Reads how the project stands now, as its dashboard draws it.',
    situations: [
      {
        when: 'a person asks how the project is going, what is stuck, what shipped or what is next',
        do: 'read status first and answer from it, naming the read each figure came from',
      },
      {
        when: 'you start working a project’s Product and do not yet know where it stands',
        do: 'read status before any list, so your next step follows what is stuck or late',
      },
    ],
    practice: [
      'Say a forecast as the range it is; a release’s issues are releases.get’s, not this read’s.',
    ],
    example: { projectId: '<project uuid>', days: 7 },
    // ISS-1183: a product role answered "how does it stand" by walking issues.list and counting
    redFlag:
      'Counting issues.list by hand to say how the project stands: it disagrees with the dashboard.',
    family: 'product.status',
    audience: ['person'],
    scenarios: ['“how does it stand” answered by counting issues.list: ISS-1183'],
  },
  needs_you: {
    purpose: 'Lists only the decisions waiting on you, each with the recommended answer and why.',
    situations: [
      {
        when: 'a person asks what they owe, or what waits on them',
        do: 'read needs_you and put each decision with its recommended answer and why',
      },
      {
        when: 'you are about to ask a person something',
        do: 'read needs_you first: the decision may already wait on them with a recommendation',
      },
    ],
    practice: ['Answer each one on the item it shapes; notDecisions counts the rest of the list.'],
    example: { projectId: '<project uuid>', limit: 10 },
    redFlag:
      'Asking a person something without reading needs_you, when it already waits on them with a recommendation.',
    family: 'product.status',
    audience: ['person'],
    scenarios: ['a person asking what waits on them, answered from needs_you'],
  },
  decisions: {
    purpose: 'Reads the decisions recorded in the project, with who decided, when and why.',
    situations: [
      {
        when: 'a person asks why something was decided, or who decided it',
        do: 'read decisions over the days in question and quote the reason recorded',
      },
      {
        when: 'you are about to decide something that may already have been settled',
        do: 'read decisions first and follow or revise the one in force, never decide it twice',
      },
    ],
    practice: ['Quote the recorded reason and the item it sits on, not your reading of it.'],
    example: { projectId: '<project uuid>', days: 30, limit: 20 },
    redFlag:
      'Deciding again what decisions holds in force, or quoting your reading of it in place of its recorded reason.',
    family: 'product.status',
    audience: ['person'],
    scenarios: ['a person asking why something was decided answered from the record'],
  },
  sheet: {
    purpose:
      'Reads the rows of a Google Sheet a person linked, read-only, a tab and range at a time.',
    situations: [
      {
        when: 'a person links a Google Sheet and the work needs what it holds',
        do: 'read it with link as posted, then tab or range and rows for more, and work from the rows returned',
      },
      {
        when: 'the read answers GOOGLE_SHEET_NOT_SHARED',
        do: 'tell the person in one line to share the sheet with the address the refusal names, at Viewer, and read it once shared',
      },
    ],
    practice: [
      'There is no write: this action and its account cannot change a sheet.',
      '`truncated` is { returned, limit }, never a count of rows left; ask a narrower range for the rest.',
    ],
    example: {
      projectId: '<project uuid>',
      link: 'https://docs.google.com/spreadsheets/d/<id>/edit#gid=0',
      rows: 50,
    },
    // ISS-1589: the guide sent a master to a raw REST call, which the judge failed
    redFlag:
      'Asking a person to paste the rows of a sheet this action reads or names the share-with address for.',
    family: 'product.status',
    audience: ['person'],
    scenarios: ['a master reading a linked Sheet through a raw REST call: ISS-1589'],
  },
  product_debt: {
    purpose: 'Lists each item the project’s product debt counts, oldest first in its group.',
    situations: [
      {
        when: 'you are handed the product debt as owed work and start clearing it',
        do: 'read product_debt and take the oldest item of a group, one at a time',
      },
      {
        when: 'a design counts and you do not know why',
        do: 'read its touchedBy: the landed issues that changed it after its last update',
      },
      {
        when: 'a design counts but its touching issue changed none of its steps',
        do: 'clear it by an act the designs group’s clearedBy names, never by a revision nobody needed',
      },
      {
        when: 'an open issue counts that no user sees, and you are the project master',
        do: 'mark it `userVisible: false` (PUT /api/issues/:id/user-visible): on a parked issue (needs_info or on_hold) send `run: "master"` from your own session; on any other open issue declare a run over it in a role that does not build, name that run as `run`, then close the run',
      },
    ],
    practice: ['A group’s count is the status figure; more.next reads the rest of a long group.'],
    example: { projectId: '<project uuid>', group: 'issues', limit: 20 },
    redFlag:
      'Searching feedback, issues, requirements and designs by hand to guess what the debt counts.',
    family: 'product.status',
    audience: ['person'],
    scenarios: [
      'the debt cleared by guessing its items: FB-1651',
      'the product debt marks of issues not parked, with no run to name: FB-1664',
    ],
  },
} satisfies Record<(typeof PROJECT_TOOL_READS)[number], CapabilityCardBody>;

export const forgeProjectTool: ContextScopedMcpToolFactory = (ctx) => {
  const reads = {
    status: forgeProjectStatusTool(ctx),
    needs_you: forgeNeedsYouTool(ctx),
    decisions: forgeDecisionsTool(ctx),
  };
  return {
    name: 'forge_project',
    description: DESCRIPTION,
    inputSchema: zodToMcpSchema(input),
    cards: CARDS,
    source: sourceOf(import.meta.url),
    route: '/api/projects',
    grant: 'projects:read',
    reach: 'project',
    permission: {
      byAction: {
        status: onArg('project.read'),
        needs_you: onArg('project.read'),
        decisions: onArg('project.read'),
        sheet: onArg('project.read'),
        product_debt: onArg('project.read'),
      },
    },
    handler: async (args) => {
      const parsed = input.safeParse(args);
      if (!parsed.success) {
        throw new RefusalError(
          requestRefusals('BAD_REQUEST', SHAPE, parsed.error),
          'BAD_REQUEST',
          SHAPE,
        );
      }
      const {
        action,
        projectId,
        days,
        limit,
        link,
        spreadsheetId,
        tab,
        range,
        rows,
        group,
        offset,
      } = parsed.data;
      if (action === 'product_debt') {
        if (offset !== undefined && !group) {
          throw new RefusalError(
            [
              {
                code: 'BAD_REQUEST',
                path: '/offset',
                detail: 'offset pages one group: name it with group',
              },
            ],
            'BAD_REQUEST',
            SHAPE,
          );
        }
        return readProductDebtList(projectId, {
          ...(group ? { group } : {}),
          offset: offset ?? 0,
          limit: Math.min(limit ?? PRODUCT_DEBT_LIMIT_DEFAULT, 100),
        });
      }
      if (action === 'sheet') {
        return {
          ok: true,
          ...(await readProjectSheet({ projectId, link, spreadsheetId, tab, range, rows })),
        };
      }
      if (action === 'status') return reads.status.handler({ projectId, days });
      if (action === 'needs_you') return reads.needs_you.handler({ projectId, limit });
      return reads.decisions.handler({ projectId, days, limit });
    },
  };
};
