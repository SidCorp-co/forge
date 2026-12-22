/**
 * A chat upload that is not a picture reaches the room agent and is attached (ISS-1512, FB-894; owner
 * 2026-12-01, SidCRM room): a docx or pdf posted in a room arrived as a bare link, its direct fetch
 * answered 403 by Rocket.Chat (the session holds no chat credential), and no act carried it to an item,
 * so the room was told it had been received. Core now records each upload on the message, names it in
 * the head (`files`), and `support.attach_file` fetches it with the room's bot credential and stores it
 * as the issue's or feedback's own attachment. Every refusal is named.
 *
 * ISS-1514 adds the read act: `support.file_text` returns a docx, a pdf or a text file's text, and a
 * file of a message whose text had a secret filtered is refused by name, for it and for attach_file.
 *
 * @direct-test-of packages/core/src/support/files.ts
 * @direct-test-of packages/core/src/support/file-text.ts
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

/** A real, minimal one-page PDF whose page shows `text`, its cross-reference table computed. */
function pdf(text: string): Buffer {
  const content = `BT /F1 18 Tf 72 700 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const at: number[] = [];
  objs.forEach((o, i) => {
    at.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of at) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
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

/**
 * This one test waits on its own polls (15 s for the secret flag, 40 s for the reads) and takes about
 * 25 s alone, so the 30 s default cut it off in the loaded whole-suite run (ISS-1624): its bound is the
 * sum of what it waits for, not the default.
 */
const READ_TEST_TIMEOUT_MS = 90_000;

describe('ISS-1514: a chat upload is read as text by a room agent, and one beside a secret is refused', () => {
  it(
    'returns a real docx, pdf and text file as text, hands any other type over as attach, refuses each failure by name, and refuses a secret-filtered message for both acts',
    async () => {
      await w.settleWarm();
      const issue = await createTestIssue(w.projectId, w.ownerId, 903, {
        status: 'open',
        createdAt: new Date(),
      });
      const out: Record<string, Answer> = {};
      let rest: { status: number; body: Record<string, unknown> } | null = null;
      let secretSeen = false;
      w.box.model = async (turn, act) => {
        for (const m of turn.messages) {
          if (m.from === 'forge' || !m.files) continue;
          if (m.text.includes('Secret')) {
            if (secretSeen) continue;
            secretSeen = true;
            out.heldRead = (await act({ action: 'file_text', message: m.message, n: 1 })) as Answer;
            out.heldAttach = (await act({
              action: 'attach_file',
              message: m.message,
              n: 1,
              attachTo: issue.key,
            })) as Answer;
            continue;
          }
          const read = (n: number) => act({ action: 'file_text', message: m.message, n });
          if (m.text.includes('second') && !out.denied) {
            out.denied = (await read(1)) as Answer;
            out.gone = (await read(2)) as Answer;
            out.big = (await read(3)) as Answer;
            out.past = (await read(9)) as Answer;
          } else if (m.text.includes('first') && !out.docx) {
            out.docx = (await read(1)) as Answer;
            out.pdf = (await read(2)) as Answer;
            out.txt = (await read(3)) as Answer;
            out.sheet = (await read(4)) as Answer;
            out.foreign = (await act({ action: 'file_text', message: 'NoSuchMessage1' })) as Answer;
            rest = await api(
              turn.token,
              'POST',
              `/api/projects/${w.projectId}/support/session/file-texts`,
              { message: m.message, n: 1 },
            );
          }
        }
      };
      const secret = await chat.sayWithImages(
        w.chat.alice,
        `Secret: ${'a1b2c3d4e5f60718'.repeat(2)}`,
        [{ name: 'plan.docx', mime: DOCX, bytes: docx('beside a secret') }],
      );
      await expect
        .poll(
          async () =>
            (
              await rows(sql`SELECT 1 FROM support_actions
               WHERE kind = 'secret_flagged' AND input->>'message' = ${secret.id}`)
            ).length,
          { timeout: 15_000 },
        )
        .toBe(1);
      const owed = (keys: string[], rest_ = false) => [
        ...keys.filter((k) => !(k in out)),
        ...(rest_ && rest === null ? ['rest'] : []),
        ...w.undelivered.map((u) => `undelivered: ${u.why}`),
      ];
      // a message sent while the box still runs the turn before it is not handed over, and the room
      // then backs off for 30 s: each waits for the acts of the one before it and for the box to idle
      await expect.poll(() => owed(['heldRead', 'heldAttach']), { timeout: 40_000 }).toEqual([]);
      await w.settleWarm();
      await chat.sayWithImages(w.chat.alice, 'Đọc giúp mình mấy file này, first', [
        { name: 'plan.docx', mime: DOCX, bytes: docx('Quarterly plan for the CRM sync') },
        { name: 'brief.pdf', mime: 'application/pdf', bytes: pdf('Supplier brief for Friday') },
        { name: 'notes.txt', mime: 'text/plain', bytes: Buffer.from('line one\nline two') },
        { name: 'sheet.xlsx', mime: 'application/vnd.ms-excel', bytes: Buffer.from('x') },
      ]);
      await expect
        .poll(() => owed(['docx', 'pdf', 'txt', 'sheet', 'foreign'], true), { timeout: 40_000 })
        .toEqual([]);
      await w.settleWarm();
      await chat.sayWithImages(w.chat.alice, 'và mấy file này nữa, second', [
        { name: 'locked.docx', mime: DOCX, bytes: Buffer.from('x'), status: 403 },
        { name: 'old.pdf', mime: 'application/pdf', bytes: Buffer.from('x'), status: 404 },
        { name: 'huge.txt', mime: 'text/plain', bytes: Buffer.alloc(10_000_001, 97) },
      ]);
      await expect
        .poll(() => owed(['denied', 'gone', 'big', 'past']), { timeout: 40_000 })
        .toEqual([]);

      // a real docx, pdf and text file come back as their text, framed as data
      for (const [key, said] of [
        ['docx', 'Quarterly plan for the CRM sync'],
        ['pdf', 'Supplier brief for Friday'],
        ['txt', 'line two'],
      ] as const) {
        expect(out[key]?.isError, JSON.stringify(out[key])).toBe(false);
        expect(JSON.stringify(out[key]), key).toContain(said);
        expect(out[key]).toMatchObject({ truncated: false });
      }
      // any other type is handed over as attach, never as read
      expect(refusalCodes(out.sheet), JSON.stringify(out.sheet)).toEqual([
        'SUPPORT_FILE_UNSUPPORTED',
      ]);
      expect(JSON.stringify(out.sheet)).toContain('support.attach_file');
      // each failure is named
      expect(refusalCodes(out.denied), JSON.stringify(out.denied)).toEqual([
        'SUPPORT_FILE_REFUSED',
      ]);
      expect(JSON.stringify(out.denied)).toContain('answered 403');
      expect(refusalCodes(out.gone), JSON.stringify(out.gone)).toEqual(['SUPPORT_FILE_GONE']);
      expect(refusalCodes(out.big), JSON.stringify(out.big)).toEqual(['SUPPORT_FILE_TOO_LARGE']);
      expect(refusalCodes(out.past), JSON.stringify(out.past)).toEqual(['SUPPORT_FILE_UNKNOWN']);
      expect(refusalCodes(out.foreign), JSON.stringify(out.foreign)).toEqual([
        'SUPPORT_MESSAGE_UNKNOWN',
      ]);
      // the REST twin answers the same read
      const got = rest as unknown as { status: number; body: Record<string, unknown> };
      expect(got.status, JSON.stringify(got.body)).toBe(200);
      expect(JSON.stringify(got.body)).toContain('Quarterly plan for the CRM sync');

      // a file of a message whose text had a secret filtered is refused, for the read and the attach
      expect(refusalCodes(out.heldRead), JSON.stringify(out.heldRead)).toEqual([
        'SUPPORT_FILE_HELD_SECRET',
      ]);
      expect(refusalCodes(out.heldAttach), JSON.stringify(out.heldAttach)).toEqual([
        'SUPPORT_FILE_HELD_SECRET',
      ]);
      expect(
        await rows(sql`SELECT 1 FROM issue_attachments WHERE issue_id = ${issue.id}::uuid`),
      ).toEqual([]);
    },
    READ_TEST_TIMEOUT_MS,
  );
});
