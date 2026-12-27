import { CURATED_ENTRY_TYPE_SHAPE, type CurationWarning } from '@forge/contracts/knowledge';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { knowledgeEntries } from '../db/schema.js';
import { EmbeddingUnavailableError, embedBatch } from '../integrations/llm/index.js';
import { embeddingsWriteUnavailableText } from '../lib/embeddings-status.js';
import { logger } from '../lib/logger.js';
import {
  knowledgeEmbedInput,
  knowledgeEmbedText,
  MAX_EMBED_CHARS,
  type UpsertKnowledgeInput,
  type UpsertKnowledgeResult,
} from './entry-input.js';
import { lessonOwnedRefusal } from './lesson-entries.js';
import { applyEntryMapFields, judgeEntryMapFields, type MapWriter } from './module-fields.js';
import { knowledgePort } from './ports.js';
import { entryProvenanceRefusal, owesProvenance, provenanceOf } from './provenance.js';
import { parseReadWhen, type ReadWhenCondition, readWhenRefusal } from './read-when.js';
import { anchorsOf, flagKnowledgeForChange, ruleChange } from './recheck.js';
import {
  metadataKeepingCard,
  metadataWithCard,
  orgRulingCardRefusal,
  ruleCardRefusal,
} from './rule-ledger.js';
import { declarationRefusal, rulingDecidersRefusal } from './ruling-deciders.js';
import { retireReplaced, subjectHeldRefusal } from './subject-held.js';

export async function upsertKnowledgeEntry(
  input: UpsertKnowledgeInput,
  writer?: MapWriter,
): Promise<UpsertKnowledgeResult> {
  const [row] = await upsertKnowledgeEntries([input], writer);
  if (!row) throw new Error('knowledge.service: upsert returned no row');
  return row;
}

const entryKey = (input: { projectId: string; slug: string }) =>
  `${input.projectId}\u0000${input.slug}`;

/** The later of two inputs on one key, whole — a multi-row upsert may name a conflict target once. */
function lastPerKey(inputs: UpsertKnowledgeInput[]): UpsertKnowledgeInput[] {
  const byKey = new Map<string, UpsertKnowledgeInput>();
  for (const input of inputs) byKey.set(entryKey(input), input);
  return [...byKey.values()];
}

/**
 * An embeddings OUTAGE degrades the WHOLE batch — `embedBatch` either answers for every text or
 * throws — and each row is then written without a vector for the backfill.
 */
async function embedEntries(
  entries: UpsertKnowledgeInput[],
): Promise<{ vectors: Array<number[] | null>; degraded: boolean }> {
  for (const entry of entries) {
    const length = knowledgeEmbedText(entry.title, entry.body).length;
    if (length <= MAX_EMBED_CHARS) continue;
    logger.warn(
      { projectId: entry.projectId, slug: entry.slug, originalLen: length },
      'knowledge.service: truncated text before embed',
    );
  }
  let embedded: number[][];
  try {
    embedded = await embedBatch(
      { surface: 'knowledge' },
      entries.map((e) => knowledgeEmbedInput(e.title, e.body)),
    );
  } catch (err) {
    if (!(err instanceof EmbeddingUnavailableError)) throw err;
    logger.warn(
      { projectId: entries[0]?.projectId, slugs: entries.map((e) => e.slug) },
      'knowledge.service: embeddings unavailable, storing degraded rows for backfill',
    );
    return { vectors: entries.map(() => null), degraded: true };
  }
  if (embedded.length !== entries.length) {
    throw new Error(
      `knowledge.service: embeddings returned ${embedded.length} vectors for ${entries.length} texts`,
    );
  }
  return { vectors: embedded, degraded: false };
}

/**
 * What a write of a kind that carries anchors keeps as its time of confirmation (ISS-1543): the
 * writer named what the entry rests on and when it stops being true, and a rewrite clears the
 * re-check a change flagged, so the write is the re-check passing.
 */
const verifiedMetadata = (input: UpsertKnowledgeInput): Record<string, unknown> =>
  owesProvenance(input.kind)
    ? { ...(input.metadata ?? {}), verifiedAt: new Date().toISOString() }
    : (input.metadata ?? {});

const baseRow = (input: UpsertKnowledgeInput, embedding: number[] | null) => ({
  projectId: input.projectId,
  slug: input.slug,
  title: input.title,
  body: input.body,
  kind: input.kind,
  injection: input.injection,
  confidence: input.confidence,
  authoredBy: input.authoredBy,
  orderIndex: input.orderIndex,
  embedding,
  metadata: verifiedMetadata(input),
  entryType: input.type ?? null,
  ...provenanceOf(input),
});

/** A degraded write keeps the stored vector where neither title nor body moved. */
const baseSet = (degraded: boolean) => ({
  title: sql`excluded.title`,
  body: sql`excluded.body`,
  kind: sql`excluded.kind`,
  injection: sql`excluded.injection`,
  confidence: sql`excluded.confidence`,
  authoredBy: sql`excluded.authored_by`,
  orderIndex: sql`excluded.order_index`,
  embedding: degraded
    ? sql`CASE WHEN ${knowledgeEntries.body} = excluded.body AND ${knowledgeEntries.title} = excluded.title THEN ${knowledgeEntries.embedding} ELSE excluded.embedding END`
    : sql`excluded.embedding`,
  // a rewrite sending no spec card keeps the card and the log its rule held (ISS-1539)
  metadata: metadataKeepingCard,
  // a term's aliases are a glossary entry's: a rewrite to another kind drops them (ISS-1256)
  term: sql`CASE WHEN excluded.kind = 'glossary' THEN ${knowledgeEntries.term} ELSE NULL END`,
  source: sql`excluded.source`,
  scope: sql`excluded.scope`,
  recheckWhen: sql`excluded.recheck_when`,
  // a rewrite sending no type keeps the one the entry had
  entryType: sql`coalesce(excluded.entry_type, ${knowledgeEntries.entryType})`,
  archivedAt: sql`null`,
  updatedAt: sql`now()`,
});

/**
 * `readWhen` is a leave-alone-by-default column: an entry whose write names no `readWhen` at
 * all must not erase a condition a person set on an earlier write, so "the key was absent" and
 * "the key was sent as `null`" are told apart HERE, before either reaches SQL — `undefined`
 * never touches the column, `null` clears it, an object replaces it. Because a single
 * `ON CONFLICT ... SET` clause is one shape for the whole statement, the batch is split into the
 * rows that touch the column and the rows that do not, each its own insert (ISS-1313 criteria
 * 19–23, 31–32).
 */
async function writeEntries(
  entries: UpsertKnowledgeInput[],
  { vectors, degraded }: { vectors: Array<number[] | null>; degraded: boolean },
) {
  const untouched: ReturnType<typeof baseRow>[] = [];
  const touched: Array<ReturnType<typeof baseRow> & { readWhen: ReadWhenCondition | null }> = [];
  for (const [i, input] of entries.entries()) {
    const row = baseRow(input, vectors[i] ?? null);
    if (input.readWhen === undefined) {
      untouched.push(row);
      continue;
    }
    const parsed = parseReadWhen(input.readWhen);
    if (!parsed.ok) throw readWhenRefusal(parsed.refusal);
    touched.push({ ...row, readWhen: parsed.value });
  }
  const set = baseSet(degraded);
  const target = [knowledgeEntries.projectId, knowledgeEntries.slug];
  const returning = {
    id: knowledgeEntries.id,
    slug: knowledgeEntries.slug,
    projectId: knowledgeEntries.projectId,
    metadata: knowledgeEntries.metadata,
  };
  // Both inserts share one transaction: two separate top-level statements would let the first
  // commit while the second fails (an invalid project id, say), turning one logical upsert into a
  // partial write — a regression from the single multi-row statement this replaced.
  return db.transaction(async (tx) => [
    ...(untouched.length > 0
      ? await tx
          .insert(knowledgeEntries)
          .values(untouched)
          .onConflictDoUpdate({ target, set })
          .returning(returning)
      : []),
    ...(touched.length > 0
      ? await tx
          .insert(knowledgeEntries)
          .values(touched)
          .onConflictDoUpdate({ target, set: { ...set, readWhen: sql`excluded.read_when` } })
          .returning(returning)
      : []),
  ]);
}

/**
 * The one write path for a knowledge entry: one `embedBatch` over every entry's embed text and
 * one multi-row upsert. `upsertKnowledgeEntry` is this called with a single input, so the embed
 * text, the truncation cut and the conflict clause have exactly one writer.
 */
export async function upsertKnowledgeEntries(
  inputs: UpsertKnowledgeInput[],
  writer?: MapWriter,
): Promise<UpsertKnowledgeResult[]> {
  if (inputs.length === 0) return [];
  const judged = lastPerKey(inputs);
  // a ruling naming who decides an act is read by every room of the project (ISS-1042)
  for (const entry of judged) {
    const deciders = rulingDecidersRefusal(entry) ?? (await declarationRefusal(entry, writer));
    if (deciders) throw deciders;
  }
  for (const projectId of new Set(judged.map((e) => e.projectId))) {
    const owned = await lessonOwnedRefusal(
      projectId,
      judged.filter((e) => e.projectId === projectId),
    );
    if (owned) throw owned;
  }
  // past the lessons' own refusal, so a write the lessons module owns is refused as theirs (ISS-1064)
  for (const entry of judged) {
    const unsourced = entryProvenanceRefusal(entry);
    if (unsourced) throw unsourced;
  }
  // a rule's spec card is judged whole before any write; a missing one is never refused (ISS-1539)
  for (const entry of judged) {
    const badCard = ruleCardRefusal(entry);
    if (badCard) throw badCard;
    const shadows = await orgRulingCardRefusal(entry);
    if (shadows) throw shadows;
  }
  const entries = await Promise.all(
    judged.map(async (e) => {
      const metadata = await metadataWithCard(e, writer);
      return metadata === e.metadata ? e : { ...e, metadata };
    }),
  );
  const mapFields = new Map<string, Awaited<ReturnType<typeof judgeEntryMapFields>>>();
  for (const entry of entries) {
    mapFields.set(entryKey(entry), await judgeEntryMapFields(entry.projectId, entry.kind, entry));
  }
  const embedded = await embedEntries(entries);
  const held = await subjectHeldRefusal(entries, embedded.vectors);
  if (held) throw held;
  const rows = await writeEntries(entries, embedded);
  for (const row of rows) {
    await applyEntryMapFields(
      row.projectId,
      row.id,
      mapFields.get(entryKey(row)) ?? null,
      writer ?? { userId: null, agency: 'agent' },
    );
  }
  const replaced = await retireReplaced(entries);
  await recheckForRules(rulesOf(entries));
  const idByKey = new Map(rows.map((r) => [entryKey(r), r.id]));
  return inputs.map((input) => {
    const id = idByKey.get(entryKey(input));
    if (!id) throw new Error(`knowledge.service: upsert returned no row for ${input.slug}`);
    const embedText = knowledgeEmbedText(input.title, input.body);
    const retired = replaced.get(input.slug);
    const warnings = typeWarnings(input);
    return {
      id,
      slug: input.slug,
      degraded: embedded.degraded,
      ...(embedded.degraded ? { unavailable: embeddingsWriteUnavailableText() } : {}),
      truncated: embedText.length > MAX_EMBED_CHARS,
      ...(retired ? { replaced: retired } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
      ...cardAnswerOf(rows.find((r) => r.id === id)?.metadata),
    };
  });
}

/** The spec card and log the stored entry holds after the write, so the writer can tell it landed. */
function cardAnswerOf(metadata: unknown) {
  const m = (metadata ?? {}) as { ruleCard?: unknown; ruleCardLog?: unknown[] };
  return m.ruleCard ? { ruleCard: m.ruleCard, ruleCardLog: m.ruleCardLog ?? [] } : {};
}

/** A rule's rewrite flags the project's entries and memories that name it (REQ-89 BC-5). */
export async function recheckForRules(rules: { projectId: string; slug: string }[]): Promise<void> {
  for (const { projectId, slug } of rules) {
    const change = ruleChange(slug);
    await flagKnowledgeForChange(projectId, change);
    await knowledgePort('flagMemoryRecheck')(projectId, change);
  }
}

/** The rule entries a batch rewrote, by project: a rule change flags what names the rule (BC-5). */
function rulesOf(entries: UpsertKnowledgeInput[]): { projectId: string; slug: string }[] {
  return entries
    .filter((e) => e.kind === 'rule' || e.injection === 'always')
    .map((e) => ({ projectId: e.projectId, slug: e.slug }));
}

/**
 * A kind owing provenance that names no type is written and told so (ISS-1121): the owner ruled that
 * a missing curation answer teaches rather than blocks, until every writer sends it.
 */
function typeWarnings(input: UpsertKnowledgeInput): CurationWarning[] {
  if (!owesProvenance(input.kind)) return [];
  return [...typeOwed(input), ...anchorWarnings(input)];
}

/**
 * A source and re-check condition that name no path, route, config key or rule (and no `anchor`) leave
 * nothing a change can meet, so the entry is never marked stale (ISS-1543, REQ-117 BC-8). Said back,
 * never refused: the writers of the existing entries send prose, and the freshness read counts it.
 */
function anchorWarnings(input: UpsertKnowledgeInput): CurationWarning[] {
  const a = anchorsOf(input.source, input.recheckWhen);
  if (input.anchor || a.paths.length + a.routes.length + a.config.length + a.rules.length > 0) {
    return [];
  }
  return [
    {
      code: 'SOURCE_ANCHOR_MISSING',
      path: '/source',
      detail: `\`${input.slug}\` names no path, route, config key or rule in \`source\` or \`recheckWhen\`, so no change can mark it stale. Name what it rests on as \`file.ts:symbol\`, \`/api/...\` or a \`config.key\`, or send \`anchor\`.`,
    },
  ];
}

function typeOwed(input: UpsertKnowledgeInput): CurationWarning[] {
  if (input.type !== undefined) return [];
  return [
    {
      code: 'CURATION_OWED',
      path: '/type',
      detail: `\`${input.slug}\` names no \`type\`, so it keeps the type it had, or reads as owing one. Send it on the next write: ${CURATED_ENTRY_TYPE_SHAPE}.`,
    },
  ];
}
