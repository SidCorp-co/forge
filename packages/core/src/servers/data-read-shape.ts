// What a typed data read may ask (ISS-1847, REQ-126 BC-10): one name of the closed list and the fields
// that read takes. Every door that orders one, the commands door included, is judged here.

import {
  SERVER_DATA_READ_TAKES,
  SERVER_DATA_READS,
  type ServerDataRead,
} from '@forge/contracts/server-data-reads';
import type { Refusal } from '../lib/refusal.js';

const SITE_ID = /^[1-9][0-9]{0,18}$/;

const isListed = (read: unknown): read is ServerDataRead =>
  (SERVER_DATA_READS as readonly unknown[]).includes(read);

/** The refusal of a data read outside the list, or lacking what its read needs; null for any other action. SQL or a write named as a read is outside the list. */
export function dataReadFault(action: string, params: Record<string, unknown>): Refusal | null {
  if (action !== 'data_read') return null;
  const { read, site, state } = params;
  if (!isListed(read)) {
    return {
      code: 'SERVER_DATA_READ_UNLISTED',
      path: '/read',
      detail: `a data read is one of ${SERVER_DATA_READS.join(', ')}, by its name; SQL, a write and any other read have no door here, so nothing was run`,
    };
  }
  const misfit = (path: string, why: string): Refusal => ({
    code: 'SERVER_COMMAND_PARAM_SHAPE',
    path,
    detail: `${read} ${why}. It takes ${SERVER_DATA_READ_TAKES[read]}`,
  });
  if (read !== 'system_alerts') {
    if (site === undefined) return misfit('/site', 'needs `site`');
    if (state !== undefined) return misfit('/state', 'takes no `state`');
  }
  if (read !== 'site_status' && site !== undefined && !SITE_ID.test(String(site))) {
    return misfit('/site', "takes the site's id, a whole number, not its name");
  }
  return null;
}
