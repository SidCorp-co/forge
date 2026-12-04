/**
 * A project's Google Sheet over REST (ISS-1575) — the door a master or a run on the forge CLI reads a
 * sheet a person linked through. A POST of a read request, as the room's session acts are: the door
 * catalog and its capability cards list REST writes, and a GET could carry no card. Core's MCP server carries no delivery tool.
 *
 * Read-only by construction: it changes nothing, and the integration's client holds no write call to import
 * (`integrations/google/client.ts`). The credential is the Google service account Forge holds in its
 * vault: nothing here accepts a key, a token or a Google host.
 *
 * A sheet that cannot be read is the refusal envelope (`GOOGLE_SHEETS_REFUSAL_CODES`) with NO `rows`
 * key, so an empty `rows` only ever means the range held none. A sheet not shared with the service
 * account is GOOGLE_SHEET_NOT_SHARED, its detail naming the address to share it with.
 *
 * Registered ONTO `integrationsRoutes` for the reason coolify-routes.ts gives.
 */

import { GOOGLE_SHEET_ROWS } from '@forge/contracts/integrations';
import type { Hono } from 'hono';
import { z } from 'zod';
import { readProjectSheet } from '../integrations/google/index.js';
import type { AuthVars } from '../middleware/auth.js';
import { zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';

/**
 * One sheet: its link as posted or its spreadsheetId (neither: the binding's default), then the tab
 * or an A1 range, and how many rows (at most GOOGLE_SHEET_ROWS.max).
 */
const sheetReadSchema = z
  .object({
    link: z.string().min(1).max(2000).optional(),
    spreadsheetId: z.string().min(1).max(200).optional(),
    tab: z.string().min(1).max(200).optional(),
    range: z.string().min(1).max(500).optional(),
    rows: z.number().int().min(1).max(GOOGLE_SHEET_ROWS.max).optional(),
  })
  .strict();

type Routes = Hono<{ Variables: AuthVars }>;

export function registerGoogleRoutes(routes: Routes): void {
  routes.post(
    '/:projectId/integrations/google/sheet-reads',
    requiresOnParam('project.read', 'projectId'),
    zValidator('json', sheetReadSchema),
    async (c) => {
      const { link, spreadsheetId, tab, range, rows } = c.req.valid('json');
      return c.json({
        ok: true,
        ...(await readProjectSheet({
          projectId: c.req.param('projectId'),
          link,
          spreadsheetId,
          tab,
          range,
          rows,
        })),
      });
    },
  );
}
