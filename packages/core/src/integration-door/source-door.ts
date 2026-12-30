/**
 * What every route on the source door shares: the grant it asks for and the host it reaches. Split
 * out so the change-request routes and the projection routes stand on one copy of each.
 */

import type { IntegrationRefusalCode } from '@forge/contracts/integrations';
import { scrubLogText } from '@forge/observability';
import type { Hono, MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  resolveSourceHost,
  type SourceHost,
  SourceHostCallError,
  SourceHostOutcomeUnknown,
  SourceHostUnavailable,
} from '../integrations/source-host/index.js';
import { refuser } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { requiresOnParam } from '../permissions/index.js';

export const refuse = refuser<IntegrationRefusalCode>('INTEGRATION_REFUSED');

export type Routes = Hono<{ Variables: AuthVars }>;

/** The permission a source-door route declares on the project its `:projectId` names. */
export const can = (level: 'project.read' | 'project.write'): MiddlewareHandler =>
  requiresOnParam(level, 'projectId');

// a rate limit, a timeout or the host down: the same call may succeed later, where a 4xx refusal will not
const TEMPORARY_STATUS = /^(408|429|5\d\d)$/;

/**
 * The host's failure, said as HOST_UNAVAILABLE; a rate-limited read names when it may be asked
 * again, as a time in its sentence and as `retryAt` / `retryAfterSeconds` in its details (ISS-1144);
 * a temporary failure naming no time still says who may ask again (ISS-2215).
 */
export function hostCallRefused(err: SourceHostCallError, now = Date.now()) {
  const said = err.detail ? ` The host said: ${scrubLogText(err.detail)}` : '';
  const retryAt = err.retryAt;
  if (!retryAt) {
    const again = TEMPORARY_STATUS.test(String(err.status))
      ? ' It is temporary and named no time: the same caller may ask again, with the same call, in a minute.'
      : '';
    return refuse('HOST_UNAVAILABLE', `${scrubLogText(err.message)}.${said}${again}`);
  }
  const retryAfterSeconds = Math.max(1, Math.ceil((retryAt.getTime() - now) / 1000));
  return refuse(
    'HOST_UNAVAILABLE',
    `${scrubLogText(err.message)}.${said} Ask again at ${retryAt.toISOString()} (in ${retryAfterSeconds} s): the same caller may, with the same call.`,
  ).withDetails({ retryAt: retryAt.toISOString(), retryAfterSeconds });
}

/**
 * The project's source host for an agent, then the call. A binding that is missing, switched off,
 * on another host or not granted to agents is refused by name, and so is the host failing: a retry
 * of HOST_UNAVAILABLE may succeed.
 */
export async function onHost<T>(
  projectId: string,
  call: (host: SourceHost) => Promise<T>,
): Promise<T> {
  try {
    return await call(await resolveSourceHost(projectId, 'agent'));
  } catch (err) {
    if (err instanceof SourceHostUnavailable) {
      throw refuse('SOURCE_HOST_UNAVAILABLE', `${err.message} (${err.reason})`);
    }
    if (err instanceof SourceHostCallError) throw hostCallRefused(err);
    if (err instanceof SourceHostOutcomeUnknown) {
      throw new HTTPException(502, {
        message: err.message,
        cause: { code: 'HOST_OUTCOME_UNKNOWN' },
      });
    }
    throw err;
  }
}
