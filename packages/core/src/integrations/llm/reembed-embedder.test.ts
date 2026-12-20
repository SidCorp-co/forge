import { afterEach, describe, expect, it } from 'vitest';
import { reembedEmbedder } from './reembed-embedder.js';

const was = { url: process.env.EMBEDDINGS_BASE_URL, key: process.env.EMBEDDINGS_API_KEY };
afterEach(() => {
  for (const [k, v] of [
    ['EMBEDDINGS_BASE_URL', was.url],
    ['EMBEDDINGS_API_KEY', was.key],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('ISS-1548: the re-embed calls the configured endpoint, no key needed', () => {
  it('refuses by name when EMBEDDINGS_BASE_URL is unset', () => {
    delete process.env.EMBEDDINGS_BASE_URL;
    expect(() => reembedEmbedder({ model: 'm', dim: 384 })).toThrow('EMBEDDINGS_BASE_URL is not');
  });

  it('builds an embedder from a base URL alone', () => {
    process.env.EMBEDDINGS_BASE_URL = 'http://tei:8080';
    delete process.env.EMBEDDINGS_API_KEY;
    expect(typeof reembedEmbedder({ model: 'm', dim: 384 })).toBe('function');
  });
});
