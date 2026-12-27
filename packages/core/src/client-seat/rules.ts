/** How a client reads a request and its words: the plain statuses, and no record key in the text. */

import type { ClientRequestStatus } from '@forge/contracts/client-seat';
import type { FeedbackSummary } from '@forge/contracts/feedback';
import type { DeliveryForecast } from '@forge/contracts/forecast';

export function clientStatusOf(
  item: Pick<FeedbackSummary, 'phase' | 'chip' | 'route'>,
  delivery: DeliveryForecast | null,
): ClientRequestStatus {
  const { phase, chip } = item;
  if (phase === 'declined') return 'declined';
  if (phase === 'resolved' || phase === 'verified') {
    return item.route?.route === 'answer' ? 'answered' : 'live';
  }
  // shipped but not yet confirmed, or built and waiting for its release
  if (delivery?.shipped || delivery?.landing.kind === 'landed') return 'testing';
  // a carrier at work reads in progress whether or not a box holds it this minute
  const working = item.route?.carriers.some((c) => c.status === 'in_progress');
  return chip === 'running' || working ? 'in_progress' : 'received';
}

const RECORD_KEY = /\b(?:ISS|FB|REQ|WF|MK|BC|PR)-?#?\d+\b/g;
const COMMIT = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g;
const TECHNICAL = /\b(?:issues?|runs?|sessions?|agents?|branch(?:es)?|commits?|sha|pipeline)\b/i;

/** A text with record keys and commit ids taken out, and the brackets they leave behind. */
export function plainText(text: string): string {
  return text
    .replace(RECORD_KEY, '')
    .replace(COMMIT, '')
    .replace(/\(\s*[,;]?\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.:;])/g, '$1')
    .trim();
}

/** Whether a release line, written for this project's people, is one a client may read. */
export const readsPlain = (line: string): boolean => !TECHNICAL.test(line);
