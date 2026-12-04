// The shape every agent tool has, whichever module holds it and whichever door serves it: the MCP
// registry (`mcp/registry.ts`) and the chat assistant's toolsets both take these.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import { z } from 'zod';
import type { PatPermission, PatRoute } from '../credentials/pat-permissions.js';
import { type TokenFence, tokenFence } from '../credentials/token-fence.js';
import type { ToolPermission } from '../middleware/declared-permission.js';
import type { McpPrincipal } from '../middleware/require-pat.js';
import { loadVisibleProjectIds, type ProjectReader } from './authz.js';
import { type Refusal, type RefusalEnvelope, refusalEnvelope } from './refusal.js';
import type { BlockStage } from './staged-block.js';

export type ToolGrantNone = { readonly none: string };

export type ToolGrantEntry = PatPermission | ToolGrantNone;

/** An action the per-action table does not name is refused, never let through. */
export type ToolGrant =
  | ToolGrantEntry
  | {
      readonly byAction: Readonly<Record<string, ToolGrantEntry>>;
      readonly defaultAction?: string;
    };

/**
 * Where a tool's work lands. `project`: in one project, which the tool resolves and fences
 * itself. `public`: in no project and on nothing private, beside a `none` grant. `{ account }`:
 * beyond any one project, so a token fenced to projects is refused; the text names the work.
 */
export type ToolReachEntry = 'project' | 'public' | { readonly account: string };

export type ToolReach =
  | ToolReachEntry
  | { readonly byAction: Readonly<Record<string, ToolReachEntry>> };

/**
 * The REST mount serving a tool's rows, one per resource its grants name, so a token is refused a
 * tool exactly where REST refuses it the route.
 */
export type ToolRoute = PatRoute | readonly PatRoute[];

/** What an example names in place of a value only its caller holds, and where the caller reads it. */
export const EXAMPLE_PLACEHOLDERS = {
  '<project uuid>': "your project's id (projects.list)",
  '<project slug>': "your project's slug (projects.get)",
  '<workflow uuid>': "the design's workflowId (design_list)",
  '<plugin sha>': 'the 40-character commit of the agent plugin your runs are pinned to',
} as const;

/** One action's own field texts and its example, as `forge_describe` answers them. */
export interface ActionDescribe {
  /** Field name to the text it carries for this action alone. */
  fields?: Readonly<Record<string, string>>;
  /** Where the schema of the document the action writes resolves (`lib/served-schema.ts`). */
  documentSchema?: string;
  /** One minimal call's arguments, without `action`; an {@link EXAMPLE_PLACEHOLDERS} key stands for a value the caller holds. */
  example: Readonly<Record<string, unknown>>;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  grant: ToolGrant;
  reach: ToolReach;
  route?: ToolRoute;
  /**
   * What each action needs its caller to hold (REQ-12 BC-20, `middleware/declared-permission.ts`);
   * absent, or silent on an action, only while ISS-824's amnesty names that action.
   */
  permission?: ToolPermission;
  /**
   * The input each action takes, as a JSON Schema object without `action`, for a tool that judges
   * each action's arguments under its own strict input (`mcp/input-gate.ts:JUDGES_OWN_ARGUMENTS`).
   * `forge_describe` answers it for one action; a tool without it has each action's arguments named
   * in its description's `action { args }:` entry (`mcp/action-catalog.ts`).
   */
  actionInputs?: Readonly<Record<string, Record<string, unknown>>>;
  /**
   * The strict request each action is judged under once the door's one flat input is read, as a JSON
   * Schema object without `action`, for a tool whose description still names each action's entry
   * (`support/tool.ts:REQUESTS`). `forge_describe` answers that request under the entry's own guide,
   * and the registry refuses an entry that names other arguments than it takes (ISS-1033).
   */
  actionRequests?: Readonly<Record<string, Record<string, unknown>>>;
  /**
   * What `forge_describe` tells of one action beyond its guide (REQ-78 BC-3): field texts that
   * replace the door's shared ones, which speak for every action, and one minimal call its input
   * accepts as written. The registry refuses a field the action's input does not take.
   */
  actionDescribe?: Readonly<Record<string, ActionDescribe>>;
  /**
   * Each action's own entry, `name { args }: what it does`, where the tool renders them one by one
   * (`support/tool-description.ts`): read alone, so a word of one entry that happens to be another
   * action's name is never taken for that action's entry. Absent, each is found in the description.
   */
  actionEntries?: Readonly<Record<string, string>>;
  /**
   * The actions this tool no longer takes, each with the refusal that names the door that replaced
   * it: a call of one is refused by it, never as an unknown action (`mcp/input-gate.ts:actionRefusal`,
   * `mcp/surface.ts`). No handler stands behind one.
   */
  retiredActions?: Readonly<Record<string, Refusal>>;
  /** Each action's capability card (ISS-1251): when to reach for it, how, and what goes wrong. */
  cards?: Readonly<Record<string, CapabilityCardBody>>;
  /**
   * The file declaring the tool, repository-relative (`sourceOf(import.meta.url)`): where its cards'
   * door lives, so a landing touching it owes the cards a re-check. Required of a tool with cards.
   */
  source?: string;
  handler: (args: Record<string, unknown>) => Promise<unknown>;
}

/** The room a chat turn answers in and who it answers, for the speaker-bound tools. */
export interface ChatTurnFacts {
  conversationId: string | null;
  speakerUserId: string | null;
  /** The handle participant answering for this project in the room; null where none is in it. */
  handleUserId: string | null;
  ecosystemId?: string | null;
  /** The images the speaker sent with this message, which a Feedback item the turn records carries. */
  images?: readonly { name: string; mime: string; dataBase64: string }[];
  /**
   * A document attached in this turn's room, read by its file name as scrubbed text, for a tool that
   * takes the document's own lines rather than the model's retyping of them.
   */
  readDocument?: (file: string) => Promise<TurnDocument>;
  /**
   * Where a block this turn draws waits until the turn's reply is judged; absent where the turn's
   * door draws no block.
   */
  blockStage?: BlockStage;
}

export type TurnDocument =
  | { ok: true; name: string; mime: string; text: string; redacted: boolean }
  | { ok: false; reason: string };

/**
 * Per-request context passed to tool factories. `projectSlug` is the optional
 * `X-Forge-Project-Slug` header.
 */
export type McpContext = {
  principal: McpPrincipal;
  projectSlug: string | null;
  boundProjectId?: string | null;
  /**
   * What a chat turn tells the tools that write on the speaker's behalf. Absent on every `/mcp`
   * request: a PAT holder speaks for itself.
   */
  turn?: ChatTurnFacts;
  /**
   * A chat turn's own token, for a tool that hands the turn's authority to a child process
   * (the `forge` CLI). Absent on `/mcp`, where the caller already holds its token.
   */
  turnToken?: string;
  /**
   * A chat turn's bound: the grant of the credential the person reached Forge with, null where
   * their project role is the whole bound. Absent on `/mcp`, where `principal.permissions` is the
   * grant each tool's declared `grant` is read against.
   */
  grant?: readonly string[] | null;
  fence?: readonly string[] | null;
  /** Audit-log fields, threaded through for `writeMcpAudit`. */
  requestId?: string;
  ip?: string | null;
  userAgent?: string | null;
};

export type ContextScopedMcpToolFactory = (ctx: McpContext) => McpTool;

const declaredInputs = new WeakMap<object, z.ZodTypeAny>();

/** A tool's published input, rendered from the schema it is judged by, which it stays tied to. */
export function zodToMcpSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  const published = z.toJSONSchema(schema) as Record<string, unknown>;
  declaredInputs.set(published, schema);
  return published;
}

/** The schema a published input was rendered from by `zodToMcpSchema`; none for one written by hand. */
export function declaredInputOf(inputSchema: object): z.ZodTypeAny | undefined {
  return declaredInputs.get(inputSchema);
}

/** The user a principal acts as. */
export function principalUserId(principal: McpPrincipal): string {
  return principal.userId;
}

/** The projects a token is fenced to, or null where the principal is not a fenced token. */
export function patEffectiveProjectIds(principal: McpPrincipal): TokenFence {
  if (principal.kind !== 'pat') return null;
  return tokenFence(principal);
}

/** The reader a tool call is: the principal's user, fenced by its token (a chat turn's: its project). */
export function projectReaderOf(principal: McpPrincipal): ProjectReader {
  return { userId: principal.userId, fence: patEffectiveProjectIds(principal) };
}

export async function loadVisibleProjectIdsForPrincipal(
  principal: McpPrincipal,
): Promise<string[]> {
  const ids = await loadVisibleProjectIds(principalUserId(principal));
  const allow = patEffectiveProjectIds(principal);
  if (allow === null) return ids;
  const allowSet = new Set(allow);
  return ids.filter((id) => allowSet.has(id));
}

/** The REST refusal body, flagged `isError`, so both doors answer one shape. */
export function refusedAnswer(
  refusals: readonly Refusal[],
  fallbackCode: string,
): RefusalEnvelope & { _mcpIsError: true } {
  return { _mcpIsError: true, ...refusalEnvelope(refusals, fallbackCode) };
}

/**
 * The repository path of the module at `metaUrl` (`import.meta.url`), from a source or a built tree:
 * `packages/core/src/forge-door/tool.ts` from `…/src/forge-door/tool.ts` or `…/dist/forge-door/tool.js`.
 */
export function sourceOf(metaUrl: string): string {
  const path = new URL(metaUrl).pathname;
  const at = Math.max(path.lastIndexOf('/src/'), path.lastIndexOf('/dist/'));
  if (at < 0) throw new Error(`sourceOf: ${path} lies under no src/ or dist/ of core`);
  const rest = path.slice(path.indexOf('/', at + 1) + 1).replace(/\.js$/, '.ts');
  return `packages/core/src/${rest}`;
}
