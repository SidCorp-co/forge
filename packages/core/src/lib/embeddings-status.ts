/**
 * What the embeddings provider last answered, kept so health and search can name it (ISS-1548): a
 * model the gateway refuses (`no_credentials` once Gemini was removed) must read as that refusal
 * on health and on every search, never as a search that quietly found nothing.
 */

interface EmbeddingsRefusal {
  model: string;
  /** The provider's own words: status and the start of its body. */
  refusal: string;
  at: string;
}

let last: EmbeddingsRefusal | null = null;

/** A call to `model` failed for a reason the service gave; the newest one stands until a call succeeds. */
export function recordEmbeddingsRefusal(model: string, refusal: string): void {
  last = { model, refusal, at: new Date().toISOString() };
}

/** A call succeeded: the refusal it follows no longer stands. */
export function recordEmbeddingsOk(): void {
  last = null;
}

/** The refusal standing now, or null where the last call answered. */
export function embeddingsRefusal(): EmbeddingsRefusal | null {
  return last;
}

/**
 * The one sentence a search or a health read says: model and refusal, by name, and what to do with
 * the answer beside it. It is read by the agent at the moment it acts on a search, so it carries
 * the teaching: keyword hits only, an empty list is not a miss, and the owner is told.
 */
export function embeddingsUnavailableText(): string {
  return `${embeddingsRefusedClause()}; only keyword matches were searched, so an empty answer is not proof nothing is held. Say so to the owner (POST /api/forge/feedback/doors) rather than retrying.`;
}

/** What a write says where its row went in without a vector: the same model and refusal words a search uses. */
export function embeddingsWriteUnavailableText(): string {
  return `${embeddingsRefusedClause()}; the write succeeded and the row is stored without a vector, found by keyword only until the model answers. Say so to the owner (POST /api/forge/feedback/doors) rather than retrying.`;
}

function embeddingsRefusedClause(): string {
  return last
    ? `embeddings unavailable: model ${last.model} refused (${last.refusal})`
    : 'embeddings unavailable';
}

/** Test-only. */
export function resetEmbeddingsStatus(): void {
  last = null;
}
