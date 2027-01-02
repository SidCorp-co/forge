import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { reembedWindowOpen } from '../lib/reembed-status.js';
import { memoryThroughFind } from './memory-filter.js';
import {
  RECALL_CHECK,
  type RecallCorpus,
  type RecallSearcher,
  type RecallVerdict,
  recallCorpusSchema,
  recordRecallVerdict,
  runRecallCheck,
} from './recall-check.js';
import { SHIPPED_RECALL_CORPUS } from './recall-corpus.js';
import { recallThroughFind } from './recall-filter.js';

const WAIT_FOR_REEMBED_MS = 60_000;

/** The two doors `POST …/knowledge/search` and `POST /api/memory/search` answer through. */
export function servedSearcher(projectId: string, readerId: string): RecallSearcher {
  const reader = { userId: readerId, fence: [projectId] };
  return async (store, query) => {
    if (store === 'knowledge') {
      const r = await recallThroughFind({ projectId, reader, query, scope: 'knowledge' });
      return { keys: r.knowledge.map((k) => k.slug), unavailable: r.unavailable };
    }
    const r = await memoryThroughFind({ projectId, reader, query });
    return { keys: r.hits.map((h) => h.id), unavailable: r.unavailable };
  };
}

/** The corpus a boot measures: the configured one (a path or inline JSON), else the one core ships. */
export function recallCorpusOf(source: string | undefined): RecallCorpus {
  if (!source) return SHIPPED_RECALL_CORPUS;
  const held = source.trimStart().startsWith('{') ? source : readFileSync(source, 'utf8');
  return recallCorpusSchema.parse(JSON.parse(held));
}

async function readerOf(corpus: RecallCorpus): Promise<{ projectId: string; ownerId: string }> {
  const named =
    'projectId' in corpus
      ? { where: eq(projects.id, corpus.projectId), what: corpus.projectId }
      : { where: eq(projects.slug, corpus.projectSlug), what: corpus.projectSlug };
  const [project] = await db
    .select({ id: projects.id, ownerId: projects.createdBy })
    .from(projects)
    .where(named.where);
  if (!project) throw new Error(`this environment holds no project ${named.what}`);
  if (!project.ownerId) throw new Error(`project ${named.what} has no owner to read as`);
  return { projectId: project.id, ownerId: project.ownerId };
}

export async function runRecallCheckFrom(source: string | undefined): Promise<RecallVerdict> {
  let verdict: RecallVerdict;
  try {
    const corpus = recallCorpusOf(source);
    const { projectId, ownerId } = await readerOf(corpus);
    verdict = await runRecallCheck(corpus, servedSearcher(projectId, ownerId));
  } catch (err) {
    verdict = {
      check: RECALL_CHECK,
      ok: false,
      failures: [`could not run: ${(err as Error).message}`],
    };
  }
  if (!verdict.ok) logger.error({ failures: verdict.failures }, `${RECALL_CHECK}: failed`);
  return recordRecallVerdict(verdict);
}

/**
 * Once each boot's re-embed is done: every boot measures, with the configured corpus or the shipped one,
 * so ops health never reads `recallCheck: null` for want of a person configuring it.
 */
export function scheduleRecallCheck(source: string | undefined): void {
  const attempt = () => {
    if (reembedWindowOpen()) {
      setTimeout(attempt, WAIT_FOR_REEMBED_MS).unref();
      return;
    }
    void runRecallCheckFrom(source);
  };
  setTimeout(attempt, WAIT_FOR_REEMBED_MS).unref();
}
