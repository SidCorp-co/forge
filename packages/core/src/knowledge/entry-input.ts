import {
  CURATED_ENTRY_TYPES,
  type CurationWarning,
  KNOWLEDGE_RECHECK_WHEN_MAX,
  KNOWLEDGE_SCOPE_MAX,
  KNOWLEDGE_SOURCE_MAX,
} from '@forge/contracts/knowledge';
import { z } from 'zod';
import type { knowledgeKinds } from '../db/schema.js';

export const MAX_EMBED_CHARS = 8192;

/** The text a knowledge entry is embedded from — title, blank line, body. */
export const knowledgeEmbedText = (title: string, body: string): string => `${title}\n\n${body}`;
/** What is actually sent to the embeddings service: the embed text cut at MAX_EMBED_CHARS. */
export const knowledgeEmbedInput = (title: string, body: string): string =>
  knowledgeEmbedText(title, body).slice(0, MAX_EMBED_CHARS);

export const knowledgeKindEnum = [
  'overview',
  'scenario',
  'workflow',
  'rule',
  'guide',
  'reference',
  'glossary',
  // one lesson's text, or one month's lesson figures (REQ-50 BC-3, BC-8); written only by the
  // lessons module (`lesson-entries.ts`)
  'lesson',
] as const satisfies readonly (typeof knowledgeKinds)[number][];

export const knowledgeInjectionEnum = ['always', 'on_demand', 'none'] as const;
export const knowledgeConfidenceEnum = ['verified', 'inferred', 'deprecated'] as const;
export const knowledgeAuthoredByEnum = ['human', 'agent', 'imported'] as const;

export const slugSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'slug must be kebab-case');
export const bodySchema = z
  .string()
  .min(1)
  .max(100_000)
  .refine((s) => s.trim().length > 0, 'body must contain more than whitespace');

export const upsertKnowledgeInputSchema = z.object({
  projectId: z.uuid(),
  slug: slugSchema,
  title: z
    .string()
    .min(1)
    .max(500)
    .refine((s) => s.trim().length > 0, 'title must contain more than whitespace'),
  body: bodySchema,
  kind: z.enum(knowledgeKindEnum).default('guide'),
  injection: z.enum(knowledgeInjectionEnum).default('on_demand'),
  confidence: z.enum(knowledgeConfidenceEnum).default('inferred'),
  authoredBy: z.enum(knowledgeAuthoredByEnum).default('agent'),
  orderIndex: z.number().int().default(0),
  metadata: z.record(z.string(), z.unknown()).optional(),
  /**
   * Left unvalidated here on purpose: an absent key and an explicit `null`
   * both have to survive to `upsertKnowledgeEntries` untouched by zod's
   * `.optional()` collapsing them, because they mean different things to the
   * write — absent leaves the stored condition alone, `null` removes it. The
   * shape itself is refused by `parseReadWhen`, with the field named, rather
   * than by a generic schema failure.
   */
  readWhen: z.unknown().optional(),
  /**
   * What the entry rests on, where it applies and the change that means it needs re-checking
   * (ISS-1064). Optional here so that a kind owing them and leaving one out is refused by name,
   * `KNOWLEDGE_PROVENANCE_MISSING` with the shape (`provenance.ts`), rather than as a generic body
   * fault; a kind owing nothing may still carry them.
   */
  source: z.string().max(KNOWLEDGE_SOURCE_MAX).nullish(),
  scope: z.string().max(KNOWLEDGE_SCOPE_MAX).nullish(),
  recheckWhen: z.string().max(KNOWLEDGE_RECHECK_WHEN_MAX).nullish(),
  /**
   * Whether the entry is a verified fact, a hypothesis or a convention (REQ-89 BC-4, ISS-1121). A
   * kind owing provenance that leaves it out is written and answered with a warning naming it, and
   * reads as owing it until a rewrite sends it.
   */
  type: z.enum(CURATED_ENTRY_TYPES).optional(),
  /**
   * The slug of the entry this one replaces (REQ-89 BC-2): written, that entry is retired as
   * superseded by this one. A new slug whose text is near-identical to a live entry's is refused
   * `KNOWLEDGE_SUBJECT_HELD` unless it names that entry here.
   */
  replaces: slugSchema.optional(),
  /**
   * The module map (ISS-1256): the module the entry belongs to, by its slug (`null` takes it out of
   * every module; absent leaves it); a glossary entry's `term` (aliases, who named it), judged by
   * `module-fields.ts:termOf` so a wrong shape is refused by name; and a code anchor
   * (`file.ts:symbol`) the entry is `anchored_at`, which a landing touching it flags for re-check.
   */
  module: z.string().trim().min(1).max(128).nullable().optional(),
  term: z.unknown().optional(),
  anchor: z.string().trim().min(1).max(600).optional(),
  /**
   * A rule's spec card (ISS-1539, REQ-117 BC-1): what a violation is, the sensor, the enforcement
   * level, the threshold, the red test and the owner. Kept on the entry beside a log of its changes;
   * a rule written with none is listed as unheld, never refused. Judged by `rule-ledger.ts`, so a
   * wrong shape is refused by name; `ruleCardWhy` says why the card was set or changed.
   */
  ruleCard: z.unknown().optional(),
  ruleCardWhy: z.string().trim().min(1).max(500).optional(),
});

export type UpsertKnowledgeInput = z.infer<typeof upsertKnowledgeInputSchema>;

export interface UpsertKnowledgeResult {
  id: string;
  slug: string;
  degraded: boolean;
  /** Where `degraded`: the model the service refused and what it said; the write still succeeded. */
  unavailable?: string;
  truncated: boolean;
  /** The entry this write retired as superseded, by its slug; present only where `replaces` named one. */
  replaced?: string;
  /** Each curation answer the write left out (ISS-1121); absent when none. */
  warnings?: CurationWarning[];
  /** The spec card the entry holds after the write, and the log of its changes (ISS-1539). */
  ruleCard?: unknown;
  ruleCardLog?: unknown[];
}
