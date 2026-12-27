import { createHash } from 'node:crypto';
import { feedbackKey } from '@forge/contracts/feedback';
import type { Refusal } from '../lib/refusal.js';

/** A sender's key is its own: the same words from another account name another item. */
export function submitDedupKey(senderId: string, submitKey: string): string {
  return `submit:${senderId}:${createHash('sha256').update(submitKey).digest('hex')}`;
}

export function submitKeyRefusal(
  submitKey: string,
  held: { fbSeq: number; title: string; body: string | null; redactedAt: Date | null },
  sent: { title: string; body?: string | null | undefined },
): Refusal | null {
  // a redacted item holds no text left to compare
  if (held.redactedAt) return null;
  if (held.title === sent.title && (held.body ?? null) === (sent.body ?? null)) return null;
  const item = feedbackKey(held.fbSeq);
  return {
    code: 'FEEDBACK_SUBMIT_KEY_REUSED',
    path: '/submitKey',
    detail: `submitKey "${submitKey}" already filed ${item} with another title or body; nothing was written and ${item} is unchanged. Resend the words ${item} holds, or send a new item under a new key.`,
  };
}
