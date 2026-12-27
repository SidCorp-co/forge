// Migration 0838 retypes an .html stored as text/plain and leaves every other row (ISS-2096 c20).

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { groundBefore, type MigrationGround } from '../helpers/migration-ground.js';

const TAG = '0838_an_html_upload_stored_as_plain_text_reads_as_html';

let ground: MigrationGround;

beforeAll(async () => {
  ground = await groundBefore(TAG);
}, 120_000);

afterAll(async () => {
  await ground.drop();
});

describe(TAG, () => {
  it('retypes a .html or .htm stored as text/plain and leaves the rest', async () => {
    const m = await ground.fresh();
    try {
      const person = randomUUID();
      const orgId = randomUUID();
      const projectId = randomUUID();
      const issueId = randomUUID();
      await m.sql`INSERT INTO users (id, email, password_hash, kind) VALUES (${person}, ${`${person}@forge.test`}, '!x', 'human')`;
      await m.sql`INSERT INTO organizations (id, slug, name, is_personal, created_by) VALUES (${orgId}, ${`org-${orgId.slice(0, 8)}`}, 'Org', false, ${person})`;
      await m.sql`INSERT INTO projects (id, slug, name, org_id, created_by) VALUES (${projectId}, ${`p-${projectId.slice(0, 8)}`}, 'Atlas', ${orgId}, ${person})`;
      await m.sql`INSERT INTO issues (id, project_id, iss_seq, title, created_by_id) VALUES (${issueId}, ${projectId}, 1, 'issue', ${person})`;
      const files: [string, string][] = [
        ['options.html', 'text/plain'],
        ['SHEET.HTM', 'text/plain'],
        ['notes.txt', 'text/plain'],
        ['page.html.png', 'image/png'],
      ];
      for (const [name, mime] of files) {
        await m.sql`INSERT INTO issue_attachments (issue_id, uploader_id, name, path, mime, size) VALUES (${issueId}, ${person}, ${name}, ${name}, ${mime}, 1)`;
      }

      await m.migrate();

      const after = await m.sql<
        { name: string; mime: string }[]
      >`SELECT name, mime FROM issue_attachments ORDER BY name`;
      expect(Object.fromEntries(after.map((r) => [r.name, r.mime]))).toEqual({
        'SHEET.HTM': 'text/html',
        'notes.txt': 'text/plain',
        'options.html': 'text/html',
        'page.html.png': 'image/png',
      });
    } finally {
      await m.drop();
    }
  });
});
