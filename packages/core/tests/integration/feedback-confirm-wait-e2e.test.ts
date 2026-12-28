/**
 * ISS-902 (FB-480): an agent-reported item whose fix only a future event can test waits on the record.
 * agenfold's FB-470, FB-472 and FB-476 needed the owner's next message in the room, which the master
 * cannot cause, and were named on its owed line on every pass with nothing to act on. The master sets a
 * wait with its reason on either door; the line leaves the item out until the date passes or a member's
 * message arrives in the project's room, then names it again; the item shows why it waits.
 *
 * ISS-1038: a room-message wait ends only on a message in its own thread, and the item keeps it.
 *
 * @direct-test-of packages/core/src/feedback/confirm-wait.ts
 * @direct-test-of packages/core/src/feedback/confirm-wait-read.ts
 * @direct-test-of packages/core/src/feedback/owed-verify.ts
 * @direct-test-of packages/core/src/forge-door/service.ts
 * @direct-test-of packages/core/src/masters/owed-confirms.ts
 */

import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { db } from '../../src/db/client.js';
import { meetRoomConfirmWaits } from '../../src/feedback/index.js';
import { api, type Body } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';
import { ago, feedback, issue, type World, world } from '../helpers/forecast-world.js';
import { declareControls } from '../helpers/project-controls.js';
import { placedMasterToken } from '../helpers/support-master.js';

/** The Forge home project, and the reporter's own project with its master box. */
let home: World;
let own: World;
let channel = '';
const tokens = { master: '', box: '', stranger: '' };

interface Refused {
  code: string;
  path: string;
  detail: string;
}
const refusalOf = (body: Body): Refused | undefined =>
  ((body.error as { refusals?: Refused[] })?.refusals ?? [])[0];

const pat = async (userId: string, projectId: string, deviceId?: string) =>
  (
    await mintPat({
      permissions: ['*'],
      userId,
      name: deviceId ? 'checkout' : 'box',
      projectIds: [projectId],
      ...(deviceId ? { deviceId } : {}),
      grantEpoch: PAT_GRANT_EPOCH,
    })
  ).plaintext;

beforeAll(async () => {
  home = await world();
  own = await world();
  channel = (await createTestUser({ kind: 'agent' })).id;
  await db.execute(sql`UPDATE users SET display_name = 'agenfold-chat' WHERE id = ${channel}`);
  const master = (await createTestUser({ kind: 'agent' })).id;
  for (const id of [channel, master]) await addProjectMember(own.projectId, id);
  tokens.master = await placedMasterToken(master, own.projectId, own.deviceId);
  tokens.box = (
    await mintPat({
      permissions: ['*'],
      userId: own.userId,
      name: 'master box',
      deviceId: own.deviceId,
      projectIds: [own.projectId],
    })
  ).plaintext;
  const elsewhere = (await createTestProject(home.userId)).id;
  const stranger = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(elsewhere, stranger);
  tokens.stranger = await pat(stranger, elsewhere);
  await db.execute(sql`
    INSERT INTO instance_settings (id, forge_home_project_id) VALUES (1, ${home.projectId})
    ON CONFLICT (id) DO UPDATE SET forge_home_project_id = ${home.projectId}
  `);
  // owner 2026-11-08 (D5): outside strict a shipped item is verified by its ship and owes no confirm;
  // the confirm these tests read is owed only where a project keeps it, under strict
  for (const id of [home.projectId, own.projectId]) {
    await declareControls(id, home.userId, { gates: { profile: 'strict' } });
  }
}, 120_000);

/** FB-470: an item about Forge the channel agent filed from its own project, shipped. */
async function shippedForgeItem(): Promise<string> {
  return (await shippedForgeItemWithCarrier()).key;
}

async function shippedForgeItemWithCarrier(): Promise<{ key: string; carrier: string }> {
  const carrier = await issue(home, { status: 'closed', createdAt: ago(30), mergedAt: ago(2) });
  const key = await feedback(home, [carrier.id]);
  const [row] = (await db.execute(sql`
    UPDATE feedback SET reported_by = ${channel}, reporter_agency = 'agent'
     WHERE project_id = ${home.projectId} AND fb_seq = ${Number(key.slice(3))}
    RETURNING id
  `)) as unknown as { id: string }[];
  await db.execute(sql`
    INSERT INTO feedback_occurrences (feedback_id, reported_by, reporter_agency, source_project_id)
    VALUES (${String(row?.id)}, ${channel}, 'agent', ${own.projectId})
  `);
  return { key, carrier: carrier.id };
}

/** The project-door twin: an item the channel agent filed in its own project, shipped. */
async function shippedOwnItem(): Promise<string> {
  const carrier = await issue(own, { status: 'closed', createdAt: ago(30), mergedAt: ago(2) });
  const key = await feedback(own, [carrier.id]);
  await db.execute(sql`
    UPDATE feedback SET reported_by = ${channel}, reporter_agency = 'agent'
     WHERE project_id = ${own.projectId} AND fb_seq = ${Number(key.slice(3))}
  `);
  return key;
}

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const forgeWait = (token: string, key: string, body: Record<string, unknown>) =>
  api(token, 'POST', `/api/forge/feedback/${key}/confirm-wait`, body);
const ownWait = (token: string, key: string, body: Record<string, unknown>) =>
  api(token, 'POST', `/api/projects/${own.projectId}/feedback/${key}/confirm-wait`, body);

/** The wait's date moved into the past, as time passing would. */
async function lapse(projectId: string, key: string): Promise<void> {
  await db.execute(sql`
    UPDATE feedback SET confirm_wait_until = now() - interval '1 minute'
     WHERE project_id = ${projectId} AND fb_seq = ${Number(key.slice(3))}
  `);
}

/** What core tells the reporter's project's master box it is owed besides issues, as its pass reads it. */
async function owedLine(): Promise<string> {
  const res = await api(tokens.box, 'POST', '/api/devices/me/master-session/verdict', {
    projectId: own.projectId,
    runnerId: own.runnerId,
    facts: {
      restarting: null,
      terminal: true,
      standing: 'proceed',
      pane: 'absent',
      capability: null,
      serversReadable: true,
      work: { poolWaits: false, jobPanes: 0 },
      conversation: { id: null, transcript: 'absent', elsewhere: 'none' },
      placement: null,
      holding: { kind: 'nothing' },
      turn: { kind: 'ended' },
      idle: {
        noWorkForSeconds: 0,
        pane: null,
        children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
      },
      limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
      nudge: { last: null, since: 'unreported' },
    },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as { work: { owedLine: string } }).work.owedLine;
}

/** Each owed confirm the line lists, by key, with what follows the key up to its door. */
const owedItems = (line: string) =>
  (/owes? (?:its|their) confirm \(([^)]*)\)/.exec(line)?.[1] ?? '').split('; ').filter(Boolean);
const owedKeys = (line: string) => owedItems(line).map((k) => k.split(' ')[0]);
/** The project door's item as the line lists it: keys repeat across projects, its door says which. */
const ownListed = (line: string, key: string) =>
  owedItems(line).find((i) => i.includes(`projects/${own.projectId}/feedback/${key}/verify`));

describe('the Forge door: a wait keeps a shipped item off the master’s line until its date (FB-470)', () => {
  it('leaves the line while the wait holds, shows why on the item, and returns once the date passes', async () => {
    const key = await shippedForgeItem();
    expect(owedKeys(await owedLine())).toContain(key);

    const reason = 'needs the owner’s next message in the room, which the master cannot send';
    const set = await forgeWait(tokens.master, key, { until: inDays(3), reason });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body).toMatchObject({
      key,
      phase: 'resolved',
      confirmWait: { until: expect.any(String), on: null, reason },
    });
    expect(owedKeys(await owedLine()), 'a waiting item leaves the line').not.toContain(key);
    const read = await api(tokens.master, 'GET', `/api/forge/feedback/${key}`);
    expect(read.body.confirmWait).toMatchObject({ reason });
    const page = await api(home.token, 'GET', `/api/projects/${home.projectId}/feedback/${key}`);
    expect(
      (page.body.feedback as Body).confirmWait,
      'the item’s page shows the wait',
    ).toMatchObject({ reason });

    await lapse(home.projectId, key);
    const back = owedItems(await owedLine()).find((i) => i.startsWith(`${key} `));
    expect(back ?? 'not listed', 'the item returns once the date passed').toContain(
      'its wait ended: its date passed',
    );
    const after = await api(tokens.master, 'GET', `/api/forge/feedback/${key}`);
    expect(after.body.confirmWait, 'a lapsed wait no longer shows').toBeNull();
  });

  it('refuses a wait with no reason by name, writing nothing', async () => {
    const key = await shippedForgeItem();
    for (const body of [{ until: inDays(3) }, { until: inDays(3), reason: '  ' }]) {
      const res = await forgeWait(tokens.master, key, body);
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      const r = refusalOf(res.body);
      expect(r).toMatchObject({ code: 'FEEDBACK_CONFIRM_WAIT_REASON_REQUIRED', path: '/reason' });
      expect(r?.detail).toContain('{ until: ISO 8601 date-time within 30 days');
    }
    expect(owedKeys(await owedLine()), 'a refused wait keeps nothing off the line').toContain(key);
  });

  it('refuses an account that neither reported the item nor acts for its reporter', async () => {
    const key = await shippedForgeItem();
    const res = await forgeWait(home.token, key, { until: inDays(3), reason: 'mine to wait' });
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(refusalOf(res.body)?.code).toBe('FORGE_FEEDBACK_NOT_YOURS');
    const stranger = await forgeWait(tokens.stranger, key, { until: inDays(3), reason: 'x' });
    expect(refusalOf(stranger.body)?.code).toBe('FORGE_FEEDBACK_NOT_FOUND');
    expect(owedKeys(await owedLine())).toContain(key);
  });

  it('the verify it waited for clears the wait', async () => {
    const key = await shippedForgeItem();
    await forgeWait(tokens.master, key, { until: inDays(3), reason: 'waits on the owner' });
    const done = await api(tokens.master, 'POST', `/api/forge/feedback/${key}/verify`, {
      evidence: 'The owner wrote in the room; the reply came in the thread on the shipped build.',
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const [row] = (await db.execute(sql`
      SELECT confirm_wait_until FROM feedback
       WHERE project_id = ${home.projectId} AND fb_seq = ${Number(key.slice(3))}
    `)) as unknown as { confirm_wait_until: Date | null }[];
    expect(row?.confirm_wait_until).toBeNull();
  });
});

// the master, 2026-11-02: a wait stands on a shipped fix; once that fix is reopened its premise is gone,
// so hiding the item until the date would be a silence
describe('a reopened fix ends the wait at once', () => {
  it('shows no wait once the carrier reopens, and the re-shipped item returns to the line saying why', async () => {
    const { key, carrier } = await shippedForgeItemWithCarrier();
    const set = await forgeWait(tokens.master, key, {
      until: inDays(14),
      reason: 'needs the owner’s next message in the room',
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(owedKeys(await owedLine())).not.toContain(key);

    const reopened = await api(home.token, 'POST', `/api/issues/${carrier}/transition`, {
      toStatus: 'reopen',
      reason: 'The fix does not hold on the shipped build.',
    });
    expect(reopened.status, JSON.stringify(reopened.body)).toBe(200);
    const read = await api(tokens.master, 'GET', `/api/forge/feedback/${key}`);
    expect(read.body.phase).toBe('planned');
    expect(read.body.confirmWait, 'a wait on a reopened fix no longer holds').toBeNull();

    // the fix ships again inside the wait's dates: the item is owed at once, not at the wait's date.
    // A release closing it is a world of its own; the row is moved as the kernel would, under its marker
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('forge.kernel_txn', txid_current()::text, true)`);
      await tx.execute(sql`UPDATE issues SET status = 'closed' WHERE id = ${carrier}`);
    });
    const back = owedItems(await owedLine()).find((i) => i.startsWith(`${key} `));
    expect(back ?? 'not listed', 'the re-shipped item returns, naming why').toContain(
      'its wait ended: the fix was reopened',
    );
  });
});

describe('the project door: a wait on the next room message (FB-476)', () => {
  /** The message `meetRoomConfirmWaits` is told arrived, as `support/inbound.ts` tells it. */
  const said = (projectId: string, thread: string, text: string) => ({
    projectId,
    rid: 'GRP-own',
    thread,
    id: `m-${thread}`,
    author: 'tuyen',
    text,
    at: new Date(),
  });

  it('ends only on a message in its own thread, keeps that message, and names it on the line (ISS-1038)', async () => {
    const key = await shippedOwnItem();
    expect(ownListed(await owedLine(), key)).toBeDefined();
    // no room recorded this item, so a room-message wait has to name where it is awaited
    const unnamed = await ownWait(tokens.master, key, {
      until: inDays(14),
      on: 'room_message',
      reason: 'the owner’s next message in the room tests the fix',
    });
    expect(unnamed.status, JSON.stringify(unnamed.body)).toBe(422);
    expect(refusalOf(unnamed.body)).toMatchObject({
      code: 'FEEDBACK_CONFIRM_WAIT_NO_THREAD',
      path: '/on',
    });
    const nowhere = await ownWait(tokens.master, key, {
      until: inDays(14),
      on: 'room_message',
      reason: 'the owner’s next message in the room tests the fix',
      rid: 'GRP-nobody',
      thread: 't-1',
    });
    expect(refusalOf(nowhere.body)).toMatchObject({
      code: 'FEEDBACK_CONFIRM_WAIT_ROOM',
      path: '/rid',
    });
    expect(ownListed(await owedLine(), key)).toBeDefined();

    // the wait as a room the project answers holds it (the room's own door is support-room-wait-e2e's)
    await db.execute(sql`
      UPDATE feedback SET confirm_wait_until = now() + interval '14 days', confirm_wait_on = 'room_message',
             confirm_wait_reason = 'the owner’s next message in the room tests the fix',
             confirm_wait_set_at = now() - interval '1 minute', confirm_wait_rid = 'GRP-own',
             confirm_wait_thread = 't-item'
       WHERE project_id = ${own.projectId} AND fb_seq = ${Number(key.slice(3))}
    `);
    expect(ownListed(await owedLine(), key)).toBeUndefined();

    // a message in another project's room, or in another thread of this one, meets nothing here
    const meet = (m: ReturnType<typeof said>) =>
      db.transaction((tx) => meetRoomConfirmWaits(tx, m));
    expect(await meet(said(home.projectId, 't-item', 'unrelated'))).toBe(0);
    expect(await meet(said(own.projectId, 't-other', 'release 620 now'))).toBe(0);
    expect(ownListed(await owedLine(), key)).toBeUndefined();

    expect(await meet(said(own.projectId, 't-item', 'it works now, thanks'))).toBe(1);
    const back = ownListed(await owedLine(), key);
    expect(back ?? 'not listed', 'the item returns naming the message that came').toContain(
      'its wait ended: @tuyen wrote message m-t-item in thread t-item of group GRP-own at ',
    );
    expect(back).toContain('it works now, thanks');
    const read = await api(tokens.master, 'GET', `/api/projects/${own.projectId}/feedback/${key}`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect((read.body.feedback as Body).confirmWaitMet).toMatchObject({
      message: 'm-t-item',
      rid: 'GRP-own',
      thread: 't-item',
      author: 'tuyen',
      text: 'it works now, thanks',
    });
  });

  it('refuses a wait with no reason, a date past the limit, and a person’s item, by name', async () => {
    const key = await shippedOwnItem();
    const bare = await ownWait(tokens.master, key, { until: inDays(3) });
    expect(bare.status, JSON.stringify(bare.body)).toBe(422);
    expect(refusalOf(bare.body)).toMatchObject({
      code: 'FEEDBACK_CONFIRM_WAIT_REASON_REQUIRED',
      path: '/reason',
    });
    const far = await ownWait(tokens.master, key, { until: inDays(31), reason: 'later' });
    expect(refusalOf(far.body)).toMatchObject({
      code: 'FEEDBACK_CONFIRM_WAIT_TOO_FAR',
      path: '/until',
    });
    const person = await ownWait(own.token, key, { until: inDays(3), reason: 'mine' });
    expect(person.status, JSON.stringify(person.body)).toBe(403);
    expect(refusalOf(person.body)?.code).toBe('FEEDBACK_CONFIRM_WAIT_FORBIDDEN');

    // an item the agent reported whose work has not shipped owes no confirm yet
    const unshipped = await feedback(own);
    await db.execute(sql`
      UPDATE feedback SET reported_by = ${channel}, reporter_agency = 'agent'
       WHERE project_id = ${own.projectId} AND fb_seq = ${Number(unshipped.slice(3))}
    `);
    const notOwed = await ownWait(tokens.master, unshipped, { until: inDays(3), reason: 'x' });
    expect(refusalOf(notOwed.body)).toMatchObject({
      code: 'FEEDBACK_CONFIRM_WAIT_NOT_OWED',
      path: '/feedback',
    });
    expect(ownListed(await owedLine(), key)).toBeDefined();
  });
});
