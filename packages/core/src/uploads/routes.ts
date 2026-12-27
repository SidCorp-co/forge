import type { AttachmentRefusalCode } from '@forge/contracts/attachments';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { sendStoredAttachment } from '../lib/attachment-headers.js';
import { refuser } from '../lib/refusal.js';
import { uploadBodyLimit } from '../lib/upload-body-limit.js';
import { invalid, noQuery, rawBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOwnCredential } from '../permissions/index.js';
import { loadAttachment, readAttachmentBytes } from './attachment-lookup.js';
import { resolveDownloadTicket } from './download-ticket-service.js';
import { persistUpload } from './persist-upload.js';
import {
  claimUploadTicket,
  recordUploadResult,
  releaseUploadTicket,
  replayOfUsedTicket,
} from './ticket-service.js';

const badRequest = (message: string, code = 'BAD_REQUEST', details?: unknown) =>
  new HTTPException(400, { message, cause: { code, details } });
const goneOrNotFound = () =>
  new HTTPException(404, {
    message: 'upload ticket not found, expired, or already used',
    cause: { code: 'UPLOAD_TICKET_INVALID' },
  });

const refuse = refuser<AttachmentRefusalCode>('ATTACHMENT_REFUSED');

const uploadIdParamSchema = z.object({ uploadId: z.uuid() });

/**
 * Capability-authenticated upload endpoint (presigned-URL pattern).
 *
 * Mounted at `/api/uploads` with NO auth middleware: the ticket id minted by
 * `POST /api/conversations/:id/attachments` is an unguessable, single-use, short-TTL capability — its
 * possession IS the authorization, so this sidesteps the JWT/PAT/device-token
 * tangle on the bearer-guarded `/api/{issues,comments}/:id/attachments` routes.
 *
 * The holder streams raw file bytes with `PUT /api/uploads/:uploadId` (no
 * multipart, no token). All attachment params (target, name, mime, uploader)
 * come from the server-side ticket, so the URL cannot be tampered with.
 */
export const uploadRoutes = new Hono();

uploadRoutes.put(
  '/:uploadId',
  requiresOwnCredential(
    'the upload ticket in the path is the credential: unguessable, single-use and short-lived, minted for a caller who could attach, and it fixes the target, name and uploader',
  ),
  uploadBodyLimit(() => {
    throw badRequest('file too large', 'FILE_TOO_LARGE');
  }),
  zValidator('param', uploadIdParamSchema, invalid('invalid uploadId')),
  rawBody(
    'application/octet-stream',
    "The file's raw bytes, not empty; its name, type and target come from the upload ticket.",
  ),
  async (c) => {
    const { uploadId } = c.req.valid('param');

    const ticket = await claimUploadTicket(uploadId);
    if (!ticket) {
      const replay = await replayOfUsedTicket(uploadId);
      if (!replay) throw goneOrNotFound();
      return c.json(replay.result, 200);
    }

    try {
      const bytes = Buffer.from(await c.req.arrayBuffer());
      if (bytes.length === 0)
        throw refuse('EMPTY_FILE', 'the body holds no bytes; PUT the file itself');

      const persisted = await persistUpload(ticket, bytes);
      await recordUploadResult(uploadId, persisted);
      return c.json(persisted, 201);
    } catch (err) {
      await releaseUploadTicket(uploadId);
      throw err;
    }
  },
);

uploadRoutes.get(
  '/download/:ticketId',
  requiresOwnCredential(
    'the download ticket in the path is the credential: short-lived and minted for a caller who could read the attachment it names, and it answers that attachment alone',
  ),
  zValidator('param', z.object({ ticketId: z.uuid() }), invalid('invalid ticketId')),
  noQuery,
  async (c) => {
    const { ticketId } = c.req.valid('param');
    const ticket = await resolveDownloadTicket(ticketId);
    if (!ticket) {
      throw new HTTPException(404, {
        message: 'download ticket not found or expired',
        cause: { code: 'DOWNLOAD_TICKET_INVALID' },
      });
    }

    const att = await loadAttachment(ticket.targetType, ticket.attachmentId);
    if (!att) {
      throw new HTTPException(404, {
        message: 'attachment not found',
        cause: { code: 'ATTACHMENT_NOT_FOUND' },
      });
    }

    return sendStoredAttachment(c, att, () => readAttachmentBytes(att), { download: true });
  },
);
