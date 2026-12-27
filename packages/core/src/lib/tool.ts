import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import { z } from 'zod';
import type { PatPermission, PatRoute } from '../credentials/pat-permissions.js';
import type { CallerSeat } from '../credentials/pat-scope.js';
import { type TokenFence, tokenFence } from '../credentials/token-fence.js';
import type { ToolPermission } from '../middleware/declared-permission.js';
import type { McpPrincipal } from '../middleware/require-pat.js';
import { loadVisibleProjectIds, type ProjectReader } from './authz.js';
import { type Refusal, type RefusalEnvelope, refusalEnvelope } from './refusal.js';
import type { BlockStage } from './staged-block.js';

export type ToolGrantNone = { readonly none: string };

export type ToolGrantEntry = PatPermission | ToolGrantNone;

export type ToolGrant =
  | ToolGrantEntry
  | {
      readonly byAction: Readonly<Record<string, ToolGrantEntry>>;
      readonly defaultAction?: string;
    };

export type ToolReachEntry = 'project' | 'public' | { readonly account: string };

export type ToolReach =
  | ToolReachEntry
  | { readonly byAction: Readonly<Record<string, ToolReachEntry>> };

export type ToolRoute = PatRoute | readonly PatRoute[];

export const EXAMPLE_PLACEHOLDERS = {
  '<project uuid>': "your project's id (projects.list)",
  '<project slug>': "your project's slug (projects.get)",
  '<workflow uuid>': "the design's workflowId (design_list)",
  '<plugin sha>': 'the 40-character commit of the agent plugin your runs are pinned to',
} as const;

export interface ActionDescribe {
  fields?: Readonly<Record<string, string>>;
  documentSchema?: string;
  example: Readonly<Record<string, unknown>>;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  grant: ToolGrant;
  reach: ToolReach;
  route?: ToolRoute;
  permission?: ToolPermission;
  actionInputs?: Readonly<Record<string, Record<string, unknown>>>;
  actionRequests?: Readonly<Record<string, Record<string, unknown>>>;
  actionDescribe?: Readonly<Record<string, ActionDescribe>>;
  // Read alone, so a word of one entry that is another action's name is never taken for it.
  actionEntries?: Readonly<Record<string, string>>;
  // A call of one is refused with the door that replaced it, never as an unknown action.
  retiredActions?: Readonly<Record<string, Refusal>>;
  cards?: Readonly<Record<string, CapabilityCardBody>>;
  source?: string;
  handler: (args: Record<string, unknown>) => Promise<unknown>;
}

export interface ChatTurnFacts {
  conversationId: string | null;
  speakerUserId: string | null;
  handleUserId: string | null;
  ecosystemId?: string | null;
  images?: readonly { name: string; mime: string; dataBase64: string }[];
  readDocument?: (file: string) => Promise<TurnDocument>;
  blockStage?: BlockStage;
}

export type TurnDocument =
  | { ok: true; name: string; mime: string; text: string; redacted: boolean }
  | { ok: false; reason: string };

export type McpContext = {
  principal: McpPrincipal;
  projectSlug: string | null;
  boundProjectId?: string | null;
  turn?: ChatTurnFacts;
  turnToken?: string;
  grant?: readonly string[] | null;
  fence?: readonly string[] | null;
  requestId?: string;
  ip?: string | null;
  userAgent?: string | null;
  /** The seat an agent's token arrived from (`middleware/caller-seat.ts`). */
  seat?: CallerSeat;
};

export type ContextScopedMcpToolFactory = (ctx: McpContext) => McpTool;

const declaredInputs = new WeakMap<object, z.ZodTypeAny>();

export function zodToMcpSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  const published = z.toJSONSchema(schema) as Record<string, unknown>;
  declaredInputs.set(published, schema);
  return published;
}

export function declaredInputOf(inputSchema: object): z.ZodTypeAny | undefined {
  return declaredInputs.get(inputSchema);
}

export function principalUserId(principal: McpPrincipal): string {
  return principal.userId;
}

export function patEffectiveProjectIds(principal: McpPrincipal): TokenFence {
  if (principal.kind !== 'pat') return null;
  return tokenFence(principal);
}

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

export function refusedAnswer(
  refusals: readonly Refusal[],
  fallbackCode: string,
): RefusalEnvelope & { _mcpIsError: true } {
  return { _mcpIsError: true, ...refusalEnvelope(refusals, fallbackCode) };
}

export function sourceOf(metaUrl: string): string {
  const path = new URL(metaUrl).pathname;
  const at = Math.max(path.lastIndexOf('/src/'), path.lastIndexOf('/dist/'));
  if (at < 0) throw new Error(`sourceOf: ${path} lies under no src/ or dist/ of core`);
  const rest = path.slice(path.indexOf('/', at + 1) + 1).replace(/\.js$/, '.ts');
  return `packages/core/src/${rest}`;
}
