import { z } from 'zod';
import { memorySources } from '../db/schema.js';
import { type ContextScopedMcpToolFactory, projectReaderOf, zodToMcpSchema } from '../lib/tool.js';
import { onArg } from '../permissions/index.js';
import { memoryFeedbackInputSchema, runMemoryFeedback } from './feedback-service.js';
import { memoryThroughFind, memorySearchInputSchema as searchInputSchema } from './find-port.js';
import { getMemoryInputSchema, runMemoryGet, runMemoryGetOne } from './get-service.js';
import { deleteMemory } from './indexer.js';
import { deleteMemoryInputSchema } from './service.js';
import { runMemoryWrite, writeMemoryInputSchema } from './write-service.js';

const ACTIONS = ['search', 'write', 'get', 'delete', 'feedback'] as const;

/** What the tool lists: every field any action takes, each optional but `action` and `projectId`. */
const listedSchema = z
  .object({
    action: z.enum(ACTIONS),
    // `strategy` left out: the strict listing refuses it by name, as the search's own schema does
    ...searchInputSchema.omit({ strategy: true }).partial().shape,
    ...getMemoryInputSchema.partial().shape,
    memoryId: z.uuid().optional(),
    ...writeMemoryInputSchema.partial().shape,
    ...memoryFeedbackInputSchema.partial().shape,
    projectId: z.uuid(),
    source: z.enum(memorySources).optional(),
  })
  .strict();

const actionOf = z.object({ action: z.enum(ACTIONS) }).loose();

function withoutAction(args: Record<string, unknown>): Record<string, unknown> {
  const { action: _action, ...rest } = args;
  return rest;
}

const DESCRIPTION =
  `Project memory, the same service \`/api/memory\` serves. Actions: ${ACTIONS.join(' | ')}. ` +
  "`search` { query, topK?, sourceFilter? }: the find door's memory filter, in its order: keyword and meaning fused by rank, no `strategy` taken, `score` the fused score (read the order, never the value). When the question names an issue key, a status or a count, answer from the tracker (`forge issue …`) and do not search. A hit with `stale: true` was superseded (`supersededBy`). A subject several entries hold is answered once, by its newest entry, naming the others in `duplicates`. Hits are point-in-time: each carries standing (verified: checked since its last write and within the project note window; unverified: a lead to check against what is live, never a fact), writtenAt, asOf (the date it speaks as of — cite it with that date, never as how things stand now), verifiedAt, staleRefs naming each issue or requirement it cites that no longer resolves, and cites linking every issue, requirement, commit and release it names (a key beside another project of the organization is read there when you may read that project; one placed in a project it does not name, or in one you may not read, is unchecked with no project). A flagged hit carries staleReason. Each hit carries `curation` {type: fact | hypothesis | convention, scope, recheckWhen, value, endsWhen, owed}: a hypothesis is a lead, never a fact. A search reads curated memory (note, knowledge, policy, decision; sourceFilter narrows it); a mirror is refused by name: issues are `find` with type issue, a comment or job copy is read through its issue. Verify, then report with `feedback`. " +
  "`write` { source (any but decision — a decision in force is a rule, a knowledge entry of kind rule, or a requirement, and a decision write is refused MEMORY_DECISION_NOT_MEMORY; a note naming no issue retires after the project's note window unverified, one naming its issue in metadata.issueId or metadata.about, or an issue key in endsWhen, when that issue is closed or dropped, unless verified since its last write; source issue with an issue's id or key is a learning about it, kept as its own note linked to it and answered with landedAs; any other comment, job or issue write is refused MEMORY_MIRROR_READ_ONLY, since those rows are core's copies), sourceRef, textContent, value, type (fact | hypothesis | convention), scope, recheckWhen, endsWhen?, updates?, metadata? }: before saving, answer how it helps later work (value), what it is (type), where it applies (scope) and the change that means re-checking it (recheckWhen: name paths, routes, config keys or rule slugs, so a landing touching one flags it); a temporary entry (a defect, a wait, a workaround) names what ends it in endsWhen: an issue key, a path, a route, a backticked config key or rule slug retires it when a landing or rule rewrite meets it; anything else (a plugin version) is warned ENDING_UNOBSERVED and flagged for re-check once the note window passes. A write leaving one out is stored as hypothesis and unscoped and answered with `warnings` naming each, and is listed as owing it until rewritten. Name another project's key as `<its slug> ISS-n`. A write on a subject already held updates that entry: the one `updates` names (an id or sourceRef), its own sourceRef, or the live entry of the same source whose text is near-identical, answered with `landedOn`; a rewrite REPLACES its body and the old one stays readable as a revision. An entry that only reads close is another subject until you say otherwise: the write is a new entry beside it, warned NEAR_ENTRY naming it; to merge, rewrite with `updates` naming it and a text carrying both. \`dryRun: true\` answers {dryRun, lands: new | replace, entry, landedOn?, warnings?} and writes nothing. Answers {id, embeddedAt, truncated, degraded, landedOn?, replaced?, warnings?}; `replaced: {revisionId}` names the revision that kept the old text (null when none was kept: same text, or a mirror source); `get` { memoryId } answers the entry with its `revisions` (newest first, each {id, text, replacedAt}) and `revisionCount`. Agent-authored sources (note/knowledge/policy): textContent ≤8192 chars, the embedding window. Keep code out: a memory states the invariant in a sentence and points at the code by path and symbol or a commit, since copied code rots on the next commit; a fenced block over 5 lines is stored as written and answered with warning CODE_BLOCK_LONG, so rewrite it when the warning comes back. " +
  '`get` { memoryId } reads one entry by its id (any state; an unknown id is refused MEMORY_NOT_FOUND), else { source?, sourceRef?, metadataFilter?, includeArchived?, limit?, offset?, orderBy?, orderDir? }: natural-key lookup, no embedding; includeArchived also answers soft-deleted rows, each carrying archivedAt. ' +
  '`delete` { source, sourceRef }: idempotent, answers {deleted: the number of rows removed}. ' +
  '`feedback` { source, sourceRef, verdict: confirmed | outdated, evidence? }: confirmed protects the row from usage decay; outdated archives it now and needs evidence. note/knowledge only. ' +
  'search and get need project membership; write, delete and feedback need writer access.';

export const forgeMemoryTool: ContextScopedMcpToolFactory = ({ principal }) => ({
  name: 'forge_memory',
  reach: 'project',
  route: '/api/memory',
  grant: {
    byAction: {
      search: 'knowledge:read',
      get: 'knowledge:read',
      write: 'knowledge:write',
      delete: 'knowledge:write',
      feedback: 'knowledge:write',
    },
  },
  // the door checks each on the project its projectId names, before the handler runs
  permission: {
    byAction: {
      search: onArg('project.read'),
      get: onArg('project.read'),
      write: onArg('project.write'),
      delete: onArg('project.write'),
      feedback: onArg('project.write'),
    },
  },
  description: DESCRIPTION,
  inputSchema: zodToMcpSchema(listedSchema),
  handler: async (args) => {
    const { action } = actionOf.parse(args);
    const rest = withoutAction(args);

    if (action === 'search') {
      const input = searchInputSchema.parse(rest);
      return memoryThroughFind({
        projectId: input.projectId,
        query: input.query,
        topK: input.topK,
        sourceFilter: input.sourceFilter,
        reader: projectReaderOf(principal),
      });
    }

    if (action === 'get') {
      if ('memoryId' in rest) {
        // One entry by id: the id is the whole question, so a filter beside it is refused.
        const one = z.object({ projectId: z.uuid(), memoryId: z.uuid() }).strict().parse(rest);
        return runMemoryGetOne(one.projectId, one.memoryId);
      }
      const input = getMemoryInputSchema.parse(rest);
      return runMemoryGet(input);
    }

    if (action === 'delete') {
      const input = deleteMemoryInputSchema.parse(rest);
      return { deleted: await deleteMemory(input.projectId, input.source, input.sourceRef) };
    }

    if (action === 'feedback') {
      const input = memoryFeedbackInputSchema.parse(rest);
      return await runMemoryFeedback(input);
    }

    const input = writeMemoryInputSchema.parse(rest);
    return runMemoryWrite(input, { writtenBy: principal.userId });
  },
});
