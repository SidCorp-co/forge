// `design.mockup_content` (ISS-2289): a mockup's content over MCP, behind the gate its REST content
// route passes (project.read, then the `mockup.content` egress rule), so a client holding only an
// MCP token reads what the web url would answer it 401.

import { MCP_DOOR } from '../lib/data-egress.js';
import { env } from '../lib/env.js';
import { RefusalError } from '../lib/refusal.js';
import type { McpContext } from '../lib/tool.js';
import { need } from '../lib/tool-args.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import { mockupFileAs } from '../mockups/index.js';
import { createDownloadTicket } from '../uploads/index.js';
import { actorOf } from './context.js';

/** The mimes an MCP client shows as a picture; an SVG is markup, read as text. */
const PICTURE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const downloadUrlOf = (ticketId: string) =>
  `${(env.PUBLIC_API_BASE_URL ?? env.APP_BASE_URL).replace(/\/+$/, '')}/api/uploads/download/${ticketId}`;

export async function mockup_content(
  ctx: McpContext,
  i: { projectId: string; mockup?: string | undefined },
) {
  const { mockup } = need(i, 'mockup_content', 'mockup');
  const actor = actorOf(ctx);
  const projectId = i.projectId;
  const file = await mockupFileAs(actor, projectId, mockup, MCP_DOOR);
  if (!file.ok) throw new RefusalError([file.refusal], 'MOCKUP_REFUSED');
  const { row } = file;
  const key = `MK-${row.mockupSeq}`;
  const ticket = await createDownloadTicket({
    targetType: 'mockup',
    attachmentId: row.id,
    projectId,
    issuedToUserId: actor.userId,
    issuedToDeviceId: null,
  });
  const meta = {
    mockup: key,
    kind: row.kind,
    mime: row.mime,
    size: row.size,
    downloadUrl: downloadUrlOf(ticket.id),
    downloadExpiresAt: ticket.expiresAt.toISOString(),
  };
  const cap = env.UPLOADS_INLINE_MAX_BYTES;
  if (row.size > cap) {
    return {
      ...meta,
      shown: false,
      reason: 'too_large',
      note: `${key} is ${row.size} bytes, over the ${cap} a read shows; download it from downloadUrl.`,
    };
  }
  const bytes = await file.read();
  const source = `mockup ${key} name="${row.name}" mime="${row.mime}"`;
  if (PICTURE_MIMES.has(row.mime)) {
    return {
      _mcpContent: [
        { type: 'text', text: markUntrusted(`${key}, a ${row.kind}.`, { source }) },
        { type: 'image', data: bytes.toString('base64'), mimeType: row.mime },
      ],
      ...meta,
      shown: true,
      image: { contentIndex: 1, mimeType: row.mime },
    };
  }
  const text = markUntrusted(bytes.toString('utf8'), { source });
  return {
    _mcpContent: [{ type: 'text', text: `${key}'s content, as data:\n\n${text}` }],
    ...meta,
    shown: true,
    text,
  };
}
