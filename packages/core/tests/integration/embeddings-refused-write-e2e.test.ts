/**
 * ISS-1548 criterion 1, against real Postgres: a refused embeddings model is named on the reads and
 * writes an operator or agent reaches. A memory or knowledge write still lands, unembedded, and its
 * answer names the model and the gateway's refusal in the words a search uses; the authenticated
 * health read names them too, and the public liveness read stays liveness-only.
 *
 * @direct-test-of packages/core/src/memory/write-service.ts
 * @direct-test-of packages/core/src/knowledge/upsert.ts
 * @direct-test-of packages/core/src/health/project-health-routes.ts
 * @direct-test-of packages/core/src/lib/embeddings-status.ts
 */

import { describe, expect, it, vi } from 'vitest';
import { api } from '../helpers/api.js';
import {
  CURATED,
  openCuratedMemoryWorld,
  putKnowledge,
  w,
  write,
} from '../helpers/curated-memory-world.js';
import { wordVector } from '../helpers/word-vector.js';

const gateway = vi.hoisted(() => ({ refuses: false }));

vi.mock('../../src/integrations/llm/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/integrations/llm/index.js')>();
  const refuse = async (): Promise<never> => {
    throw new real.EmbeddingUnavailableError('refused');
  };
  return {
    ...real,
    embed: async (_s: unknown, text: string) => (gateway.refuses ? refuse() : wordVector(text)),
    embedQuery: async (_s: unknown, text: string) => wordVector(text),
    embedBatch: async (_s: unknown, texts: string[]) =>
      gateway.refuses ? refuse() : texts.map(wordVector),
  };
});

openCuratedMemoryWorld();

async function refused<T>(run: () => Promise<T>): Promise<T> {
  const { recordEmbeddingsRefusal, resetEmbeddingsStatus } = await import(
    '../../src/lib/embeddings-status.js'
  );
  gateway.refuses = true;
  recordEmbeddingsRefusal('gm/gemini-embedding-001', '503: no_credentials');
  try {
    return await run();
  } finally {
    gateway.refuses = false;
    resetEmbeddingsStatus();
  }
}

describe('ISS-1548: a write the refused model could not embed names the model and the refusal', () => {
  it('answers a memory write degraded with the model and the refusal, and the row is stored', async () => {
    const res = await refused(() =>
      write({
        ...CURATED,
        source: 'note',
        sourceRef: 'iss1548/refused',
        textContent: 'a note qzx',
      }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.degraded).toBe(true);
    expect(String(res.body.unavailable)).toContain('gm/gemini-embedding-001');
    expect(String(res.body.unavailable)).toContain('no_credentials');
  });

  it('answers a knowledge write degraded with the model and the refusal, and the entry is stored', async () => {
    const res = await refused(() =>
      putKnowledge('iss1548-refused', {
        kind: 'guide',
        title: 'Refused model',
        body: 'a guide written while the model is refused',
        source: 'packages/core/src/knowledge/upsert.ts:upsertKnowledgeEntries, ISS-1548',
        scope: 'every knowledge write while the model is refused',
        recheckWhen: 'upsertKnowledgeEntries moves',
      }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.degraded).toBe(true);
    expect(String(res.body.unavailable)).toContain('gm/gemini-embedding-001');
    expect(String(res.body.unavailable)).toContain('no_credentials');
  });

  it('adds nothing to a write the model embedded', async () => {
    const res = await write({
      ...CURATED,
      source: 'note',
      sourceRef: 'iss1548/embedded',
      textContent: 'an embedded note wbr',
    });
    expect(res.body.degraded).toBe(false);
    expect(res.body.unavailable).toBeUndefined();
  });
});

describe('ISS-1548: the health read an operator reaches names the refused model', () => {
  it('answers unavailable with the model and refusal behind a credential, and nothing public', async () => {
    const read = await refused(() => api(w.token, 'GET', '/api/projects/health/embeddings'));
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body).toMatchObject({
      status: 'unavailable',
      model: 'gm/gemini-embedding-001',
      refusal: '503: no_credentials',
    });
    const anon = await api('', 'GET', '/api/projects/health/embeddings');
    expect(anon.status).toBe(401);
    const live = await api('', 'GET', '/api/health');
    expect(JSON.stringify(live.body)).not.toContain('gemini');
  });
});
