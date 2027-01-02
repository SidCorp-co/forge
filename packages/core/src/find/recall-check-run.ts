import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { reembedWindowOpen } from '../lib/reembed-status.js';
import { memoryThroughFind } from './memory-filter.js';
import {
  RECALL_CHECK,
  type RecallSearcher,
  type RecallVerdict,
  recallCorpusSchema,
  recordRecallVerdict,
  runRecallCheck,
} from './recall-check.js';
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

export async function runRecallCheckFrom(source: string): Promise<RecallVerdict> {
  let verdict: RecallVerdict;
  try {
    const held = source.trimStart().startsWith('{') ? source : readFileSync(source, 'utf8');
    const corpus = recallCorpusSchema.parse(JSON.parse(held));
    const [owner] = await db
      .select({ id: projects.createdBy })
      .from(projects)
      .where(eq(projects.id, corpus.projectId));
    if (!owner?.id) throw new Error(`no project ${corpus.projectId} with an owner to read as`);
    verdict = await runRecallCheck(corpus, servedSearcher(corpus.projectId, owner.id));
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

export function scheduleRecallCheck(source: string | undefined): void {
  if (!source) return;
  const attempt = () => {
    if (reembedWindowOpen()) {
      setTimeout(attempt, WAIT_FOR_REEMBED_MS).unref();
      return;
    }
    void runRecallCheckFrom(source);
  };
  setTimeout(attempt, WAIT_FOR_REEMBED_MS).unref();
}
