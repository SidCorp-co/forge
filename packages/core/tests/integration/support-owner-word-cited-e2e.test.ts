import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { runWithPatScope } from '../../src/credentials/pat-scope.js';
import { db } from '../../src/db/client.js';
import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/namespace.js';
import { caseAct } from '../../src/support/case-act.js';
import { settleOwnerWait } from '../../src/support/owner-settle.js';
import { insertAction, type RoomRow, roomsOfProject } from '../../src/support/store.js';
import { postTechnical } from '../../src/support/technical-channel.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, rows } from '../helpers/factories.js';
import { AgentWorld, OWNER_ID } from '../helpers/support-agent-world.js';

// @direct-test-of packages/core/src/support/owner-word-cited.ts
// @direct-test-of packages/core/src/support/owner-settle.ts
// @direct-test-of packages/core/src/support/case-act.ts
// @direct-test-of packages/core/src/support/question-task.ts

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const BABO = {
  name: 'babo',
  persona: 'You are Babo. You coordinate Forge and delivery for the team.',
  grants: ['read'],
};
// a 1x1 PNG, as the owner's screenshot
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const w = new AgentWorld();
let ops = '';
let slug = '';
let siblingId = '';
let tech = '';
let agent: RoomRow;
let shared: RoomRow;

const link = () =>
  db.execute(sql`
    INSERT INTO assistant_speaker_links (source, external_namespace, external_id, user_id, confirmed_via)
    SELECT 'rocketchat', ${namespaceFromServerUrl(w.stand.serverUrl)}, ${OWNER_ID}, ${w.ownerId}, 'channel_email_match'
     WHERE NOT EXISTS (SELECT 1 FROM assistant_speaker_links WHERE external_id = ${OWNER_ID})`);

beforeAll(async () => {
  await w.openAgent();
  ops = w.stand.rid3;
  [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  const [home] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  const sibling = await createTestProject(w.ownerId, { orgId: String(home?.org_id) });
  await addProjectMember(sibling.id, w.ownerId, 'owner');
  siblingId = sibling.id;
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Babo',
    config: { serverUrl: w.stand.serverUrl, role: BABO },
    secrets: { authToken: w.stand.bot.authToken, userId: w.stand.bot.userId },
    bindings: [
      {
        projectId: sibling.id,
        role: 'service',
        target: { provider: 'rocketchat', rids: [ops], operations: { scope: 'forge' } },
      },
    ],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  await settleOutbox();
  await w.settleWarm();
  await db.execute(
    sql`UPDATE project_config_documents SET document = document - 'technicalChannel', revision = revision + 1 WHERE project_id = ${w.projectId}`,
  );
  const mine = (await roomsOfProject(w.projectId)).find((r) => r.rid === w.stand.rid);
  const theirs = (await roomsOfProject(siblingId)).find((r) => r.rid === ops);
  if (!mine || !theirs) throw new Error('the agent room or the shared operations room is missing');
  agent = mine;
  shared = theirs;
  // the project's own thread of the shared room, opened by its first need
  const opened = await postTechnical(agent, 'Kênh kỹ thuật của dự án', '/need');
  if (!opened.ok || !opened.value.thread) throw new Error(JSON.stringify(opened));
  tech = opened.value.thread;
  await link();
}, 120_000);

afterAll(() => w.stop());

/** A message the chat server signed for `by`, recorded on the shared room's row as inbound records it. */
async function plant(id: string, by: { key: string; label: string }, text: string, thread = tech) {
  w.stand.uploads.set(id, { bytes: PNG, mime: 'image/png' });
  await insertAction({
    roomId: shared.id,
    projectId: shared.projectId,
    conversationId: null,
    kind: 'message_in',
    actorKind: 'member',
    actorKey: by.key,
    actorLabel: by.label,
    thread,
    externalId: id,
    input: {
      text,
      images: [
        {
          name: 'clip.png',
          mime: 'image/png',
          ref: `${w.stand.serverUrl}/file-upload/${id}/clip.png`,
        },
      ],
    },
  });
}
const OWNER = { key: OWNER_ID, label: 'alice' };

describe('ISS-2288 c3 c4 (ISS-1856): an owner message answers only the wait it was written for, and a case once', () => {
  const ownerNamed = (owner: string | null) =>
    db.execute(
      owner
        ? sql`UPDATE integration_bindings SET config = jsonb_set(config, '{operations,owner}', to_jsonb(${owner}::text)) WHERE id = ${shared.bindingId}::uuid`
        : sql`UPDATE integration_bindings SET config = config #- '{operations,owner}' WHERE id = ${shared.bindingId}::uuid`,
    );
  beforeAll(() => ownerNamed(OWNER_ID));
  afterAll(() => ownerNamed(null));
  const caseState = async (caseId: string) =>
    (
      await rows<{ waiting_on_role: string | null; n: number }>(
        sql`SELECT waiting_on_role, (SELECT count(*)::int FROM case_messages WHERE case_id = ${caseId}::uuid) AS n FROM cases WHERE id = ${caseId}::uuid`,
      )
    )[0];
  const at = (id: string, when: Date) =>
    db.execute(
      sql`UPDATE support_actions SET created_at = ${when.toISOString()}::timestamptz WHERE external_id = ${id} AND kind = 'message_in'`,
    );
  const waitBeganAt = (caseId: string, when: Date) =>
    db.execute(
      sql`UPDATE case_messages SET created_at = ${when.toISOString()}::timestamptz WHERE case_id = ${caseId}::uuid AND seq = (SELECT max(seq) FROM case_messages WHERE case_id = ${caseId}::uuid AND move = 'wait')`,
    );
  const settle = (caseId: string, message: string) =>
    runWithPatScope({ projectIds: [shared.projectId], tokenId: randomUUID() }, () =>
      settleOwnerWait(shared, { thread: tech, case: caseId, message }),
    );
  const sayCiting = (caseId: string, ownerMessage: string) =>
    runWithPatScope({ projectIds: [shared.projectId], tokenId: randomUUID() }, () =>
      caseAct(shared, {
        action: 'case_say',
        project: slug,
        case: caseId,
        body: 'He chose Yes in the technical thread.',
        ownerMessage,
        resolve: { outcome: 'Yes, as he said.' },
      }),
    );
  const onHim = async (title: string) => {
    const res = await api(w.owner, 'POST', `/api/projects/${w.projectId}/cases`, {
      title,
      as: 'master',
      message: 'This needs the owner’s decision.',
      seats: [{ role: 'master' }, { role: 'owner' }, { role: 'asker' }, { role: 'room_agent' }],
      waitOn: { role: 'owner' },
      options: [{ label: 'Yes' }, { label: 'No' }],
      recommendation: 'Yes',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return String(res.body.id);
  };
  const backOnHim = async (caseId: string) => {
    const res = await api(w.owner, 'POST', `/api/cases/${caseId}/messages`, {
      as: 'master',
      body: 'One more decision of yours.',
      waitOn: { role: 'owner' },
      options: [{ label: 'Yes' }, { label: 'No' }],
      recommendation: 'Yes',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };

  it('refuses an 11:11 message for a wait begun at 11:53, and again at 13:29, through both case actions, adding nothing', async () => {
    const caseId = await onHim('ISS-1856: waits on him since 11:53');
    await insertAction({
      roomId: shared.id,
      projectId: shared.projectId,
      conversationId: null,
      thread: tech,
      kind: 'routed',
      actorKind: 'core',
      tool: 'owner_wait_surface',
      input: { wait: `case ${caseId}` },
    });
    const day = Date.now() - 6 * 3_600_000;
    await plant('M-1111', OWNER, 'Làm theo đề xuất');
    await at('M-1111', new Date(day));
    await waitBeganAt(caseId, new Date(day + 42 * 60_000));
    const before = await caseState(caseId);
    for (const out of [await settle(caseId, 'M-1111'), await sayCiting(caseId, 'M-1111')]) {
      expect(out.ok, JSON.stringify(out)).toBe(false);
      expect(JSON.stringify(out)).toContain('SUPPORT_OWNER_WORD_BEFORE_WAIT');
    }
    expect(await caseState(caseId)).toEqual(before);
    expect(before?.waiting_on_role).toBe('owner');

    await plant('M-1200', OWNER, 'Đồng ý');
    await at('M-1200', new Date(day + 50 * 60_000));
    expect((await settle(caseId, 'M-1200')).ok).toBe(true);
    await backOnHim(caseId);
    await waitBeganAt(caseId, new Date(day + 138 * 60_000));
    const second = await caseState(caseId);
    const stale = await sayCiting(caseId, 'M-1111');
    expect(JSON.stringify(stale)).toContain('SUPPORT_OWNER_WORD_BEFORE_WAIT');
    expect(await caseState(caseId)).toEqual(second);
  });

  it('refuses a second citation of one owner message in a case by name, leaving the case unchanged, through both case actions', async () => {
    const caseId = await onHim('ISS-1856: one message, one say');
    await insertAction({
      roomId: shared.id,
      projectId: shared.projectId,
      conversationId: null,
      thread: tech,
      kind: 'routed',
      actorKind: 'core',
      tool: 'owner_wait_surface',
      input: { wait: `case ${caseId}` },
    });
    await plant('M-once', OWNER, 'Yes');
    expect((await settle(caseId, 'M-once')).ok).toBe(true);
    await backOnHim(caseId);
    await waitBeganAt(caseId, new Date(Date.now() - 3_600_000));
    const before = await caseState(caseId);
    for (const out of [await settle(caseId, 'M-once'), await sayCiting(caseId, 'M-once')]) {
      expect(out.ok, JSON.stringify(out)).toBe(false);
      expect(JSON.stringify(out)).toContain('SUPPORT_OWNER_WORD_ALREADY_CITED');
    }
    expect(await caseState(caseId)).toEqual(before);
    expect(before?.waiting_on_role).toBe('owner');
  });
});
