/**
 * A chat upload that is not a picture reaches the room agent and is attached (ISS-1512, FB-894; owner
 * 2026-12-01, SidCRM room): a docx or pdf posted in a room arrived as a bare link, its direct fetch
 * answered 403 by Rocket.Chat (the session holds no chat credential), and no act carried it to an item,
 * so the room was told it had been received. Core now records each upload on the message, names it in
 * the head (`files`), and `support.attach_file` fetches it with the room's bot credential and stores it
 * as the issue's or feedback's own attachment. Every refusal is named.
 *
 * @direct-test-of packages/core/src/support/files.ts
 * @direct-test-of packages/core/src/support/file-routes.ts
 * @direct-test-of packages/core/src/support/inbound.ts
 * @direct-test-of packages/core/src/support/prompt.ts
 * @direct-test-of packages/core/src/support/acts.ts
 * @direct-test-of packages/core/src/integrations/rocketchat/rest-message.ts
 */

import { crc32, deflateRawSync } from 'node:zlib';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { createTestFeedback, createTestIssue, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld, type TurnMessage } from '../helpers/support-world.js';

/** A real, minimal .docx: a zip holding the content types, the package relations and one paragraph. */
function docx(text: string): Buffer {
  const entries: [string, string][] = [
    [
      '[Content_Types].xml',
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ],
    [
      '_rels/.rels',
      '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ],
    [
      'word/document.xml',
      `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
    ],
  ];
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, body] of entries) {
    const raw = Buffer.from(body);
    const packed = deflateRawSync(raw);
    const n = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc32(raw), 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(n.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(crc32(raw), 16);
    dir.writeUInt32LE(packed.length, 20);
    dir.writeUInt32LE(raw.length, 24);
    dir.writeUInt16LE(n.length, 28);
    dir.writeUInt32LE(offset, 42);
    local.push(head, n, packed);
    central.push(dir, n);
    offset += 30 + n.length + packed.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const w = new SupportWorld();
let chat: StandInRocketChat;

beforeAll(async () => {
  await w.start();
  await w.bind();
  chat = w.chat as StandInRocketChat;
}, 120_000);
afterAll(() => w.stop());

type Answer = Record<string, unknown>;

describe('ISS-1512: a chat upload that is not a picture is named and attached', () => {
  it('names each upload in the head, attaches a docx to an issue and to a feedback with its bytes, and refuses by name what it cannot', async () => {
    await w.settleWarm();
    const issue = await createTestIssue(w.projectId, w.ownerId, 901, {
      status: 'open',
      createdAt: new Date(),
    });
    const fb = await createTestFeedback(w.projectId, w.ownerId, 902);
    const bytes = docx('Quarterly plan for the CRM sync');
    let seen: TurnMessage | null = null;
    const out: Record<string, Answer> = {};
    let rest: { status: number; body: Record<string, unknown> } | null = null;
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from === 'forge' || !m.files || seen) continue;
        seen = m;
        const base = { action: 'attach_file', message: m.message };
        out.issue = (await act({ ...base, n: 1, attachTo: issue.key })) as Answer;
        out.twice = (await act({ ...base, n: 1, attachTo: issue.key })) as Answer;
        out.feedback = (await act({ ...base, n: 1, attachTo: fb })) as Answer;
        out.gone = (await act({ ...base, n: 2, attachTo: issue.key })) as Answer;
        out.denied = (await act({ ...base, n: 3, attachTo: issue.key })) as Answer;
        out.past = (await act({ ...base, n: 9, attachTo: issue.key })) as Answer;
        out.nowhere = (await act({ ...base, n: 1, attachTo: 'ISS-99999' })) as Answer;
        out.foreign = (await act({
          action: 'attach_file',
          message: 'NoSuchMessage1',
          attachTo: issue.key,
        })) as Answer;
        rest = await api(
          turn.token,
          'POST',
          `/api/projects/${w.projectId}/support/session/file-attachments`,
          { message: m.message, n: 1, attachTo: 'ISS-99999' },
        );
      }
    };
    const posted = await chat.sayWithImages(
      w.chat.alice,
      'Gửi file kế hoạch, giữ cùng ticket nhé',
      [
        { name: 'plan.docx', mime: DOCX, bytes },
        { name: 'old.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF-1.4'), status: 404 },
        {
          name: 'locked.xlsx',
          mime: 'application/vnd.ms-excel',
          bytes: Buffer.from('x'),
          status: 403,
        },
      ],
    );
    await expect
      .poll(() => Object.keys(out).length === 8 && rest !== null, { timeout: 25_000 })
      .toBe(true);

    // the head names every upload: place, name, type, and the act that attaches it, never a bare link
    const head = (seen as unknown as TurnMessage & { files: Record<string, unknown> }).files;
    expect(head).toMatchObject({
      count: 3,
      items: [
        { n: 1, name: 'plan.docx', mime: DOCX },
        { n: 2, name: 'old.pdf', mime: 'application/pdf' },
        { n: 3, name: 'locked.xlsx', mime: 'application/vnd.ms-excel' },
      ],
    });
    expect(String(head.attach)).toContain(`support.attach_file { message: "${posted.id}"`);

    // the docx is stored as the issue's own attachment, with its bytes
    expect(out.issue?.isError, JSON.stringify(out.issue)).toBe(false);
    const onIssue = await rows<{ name: string; mime: string; size: number }>(
      sql`SELECT name, mime, size FROM issue_attachments WHERE issue_id = ${issue.id}::uuid`,
    );
    expect(onIssue).toEqual([{ name: 'plan.docx', mime: DOCX, size: bytes.byteLength }]);
    // the same name twice is refused by name, never attached twice nor answered as received
    expect(refusalCodes(out.twice), JSON.stringify(out.twice)).toEqual([
      'SUPPORT_FILE_NOT_ATTACHED',
    ]);
    expect(JSON.stringify(out.twice)).toContain('not attached');
    // and onto a feedback
    expect(out.feedback?.isError, JSON.stringify(out.feedback)).toBe(false);
    const onFeedback = await rows<{ name: string; size: number }>(
      sql`SELECT a.name, a.size FROM feedback_attachments a JOIN feedback f ON f.id = a.feedback_id WHERE f.project_id = ${w.projectId}::uuid AND f.fb_seq = 902`,
    );
    expect(onFeedback).toEqual([{ name: 'plan.docx', size: bytes.byteLength }]);

    // each refusal is named
    expect(refusalCodes(out.gone), JSON.stringify(out.gone)).toEqual(['SUPPORT_FILE_GONE']);
    expect(refusalCodes(out.denied), JSON.stringify(out.denied)).toEqual(['SUPPORT_FILE_REFUSED']);
    expect(JSON.stringify(out.denied)).toContain('answered 403');
    expect(refusalCodes(out.past), JSON.stringify(out.past)).toEqual(['SUPPORT_FILE_UNKNOWN']);
    expect(refusalCodes(out.nowhere), JSON.stringify(out.nowhere)).toEqual([
      'SUPPORT_FILE_TARGET_UNKNOWN',
    ]);
    expect(refusalCodes(out.foreign), JSON.stringify(out.foreign)).toEqual([
      'SUPPORT_MESSAGE_UNKNOWN',
    ]);
    const got = rest as unknown as { status: number; body: Record<string, unknown> };
    expect(got.status, JSON.stringify(got.body)).toBe(404);
    expect(JSON.stringify(got.body)).toContain('SUPPORT_FILE_TARGET_UNKNOWN');

    // nothing was posted in the thread
    expect(await w.linesIn(posted.id)).toEqual([]);
  });
});
