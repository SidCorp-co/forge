import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentSessions } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { portSlot } from '../lib/port-slot.js';
import { broadcastSession } from './broadcast.js';
import { isSystemNoise, stripSystemNoise } from './content-filter.js';
import { agentSessionsPorts } from './ports.js';

const MAX_TITLE_CHARS = 60;
const TITLE_MAX_TOKENS = 24;

const TITLE_PROMPT_SLUG = 'session-auto-title';

const teaching = portSlot<{ taughtText(slug: string): Promise<{ body: string }> }>(
  'agent-sessions title',
  'provideSessionTitleTeaching',
);
export const provideSessionTitleTeaching = teaching.provide;

function postProcessTitle(raw: string): string | null {
  let title = raw
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!title || isSystemNoise(title)) return null;
  if (title.length > MAX_TITLE_CHARS) title = title.slice(0, MAX_TITLE_CHARS).trim();
  return title || null;
}

/**
 * Ask the deployment-configured fast model (`callFastModel`, one
 * OpenAI-compatible endpoint — same best-effort channel memory-v2 uses) for a short
 * (3-6 word) topic label for a conversation's first user message, in the
 * message's own language. Best-effort: returns `null` on any failure, empty
 * input, or a system-noise message — never throws.
 */
async function generateSessionTitle(userMessage: string): Promise<string | null> {
  const sanitized = stripSystemNoise(userMessage.replace(/\s+/g, ' ').trim());
  if (!sanitized) return null;
  const { body } = await teaching.get().taughtText(TITLE_PROMPT_SLUG);
  const raw = await agentSessionsPorts().callFastModel(
    { surface: 'agent-session' },
    body.replace('{message}', () => sanitized),
    TITLE_MAX_TOKENS,
  );
  if (!raw) return null;
  const title = postProcessTitle(raw);
  if (title === null) return null;
  const foreign = agentSessionsPorts().foreignScriptChars(title, sanitized);
  if (foreign.length > 0) {
    logger.warn(
      { chars: foreign, title: title.slice(0, 60) },
      'auto-title: refused a title in a script its message never showed it',
    );
    return null;
  }
  return title;
}

interface ApplyAutoTitleArgs {
  sessionId: string;
  userMessage: string;
  /** The synchronous `deriveChatTitle` value already persisted on the turn. */
  fallbackTitle: string;
}

export async function applyAutoTitleAsync(args: ApplyAutoTitleArgs): Promise<void> {
  try {
    const ai = await generateSessionTitle(args.userMessage);
    if (!ai || ai === args.fallbackTitle) return;
    const [row] = await db
      .update(agentSessions)
      .set({ title: ai })
      .where(and(eq(agentSessions.id, args.sessionId), eq(agentSessions.title, args.fallbackTitle)))
      .returning({
        id: agentSessions.id,
        projectId: agentSessions.projectId,
        deviceId: agentSessions.deviceId,
        status: agentSessions.status,
        kind: agentSessions.kind,
        userId: agentSessions.userId,
        metadata: agentSessions.metadata,
      });
    if (!row) return;
    broadcastSession(row, 'agent-session.updated');
  } catch (err) {
    logger.warn(
      { err: (err as Error).message, sessionId: args.sessionId },
      'auto-title: failed to apply AI title',
    );
  }
}
