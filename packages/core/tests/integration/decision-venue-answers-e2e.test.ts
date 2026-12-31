import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/namespace.js';
import { roomsOfProject } from '../../src/support/store.js';
import { registerVenueAsks, venueItemsOf } from '../../src/support/venue-ask-record.js';
import { takeThreadReply } from '../../src/support/venue-asks.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { AgentWorld, OWNER_ID } from '../helpers/support-agent-world.js';

// @direct-test-of packages/core/src/support/venue-asks.ts
// @direct-test-of packages/core/src/support/venue-ask-record.ts
// @direct-test-of packages/core/src/support/decider-reply.ts
//
// ISS-2112 c5 (ISS-2395 c5): a decision a door posts in the project's decision thread in place of a
// direct message is recorded with the waits it asks, as each door records it (a raise with the item
// it carries, the reminder's post and its direct message with the waits they link), and the person's
// reply in that thread is recorded against the wait it quotes, else the thread's latest post where
// that post asks one wait. A reply on a post asking several that quotes nothing records nothing.

const w = new AgentWorld();
let room: Awaited<ReturnType<typeof roomsOfProject>>[number];
let seq = 0;
const id17 = (n: number) => `VenuePost${String(n).padStart(8, '0')}`;

const reply = (tmid: string, text: string, userId = OWNER_ID) =>
  ({
    id: randomUUID(),
    rid: room.rid,
    tmid,
    text,
    userId,
    isSystem: false,
    isEdited: false,
    images: [],
  }) as never;

async function question(): Promise<string> {
  const res = await api(w.owner, 'POST', '/api/questions', {
    issueId: w.issueId,
    blockerKind: 'human',
    prompt: `Ship the size-M print rule? ${++seq}`,
    options: [
      { id: 'yes', label: 'Yes', authority: 'writer', bindsTo: 'project', executedBy: 'agent' },
      { id: 'no', label: 'No', authority: 'writer', bindsTo: 'project', executedBy: 'agent' },
    ],
    recommendedOptionId: 'yes',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return String(res.body.id);
}

async function caseOnOwner(): Promise<string> {
  const opened = await api(w.owner, 'POST', `/api/projects/${w.projectId}/cases`, {
    title: `Old files after the fix ${++seq}`,
    as: 'room_agent',
    message: 'A user’s export lacks a column.',
    seats: [{ role: 'master' }, { role: 'owner' }, { role: 'asker' }],
    waitOn: { role: 'master' },
  });
  expect(opened.status, JSON.stringify(opened.body)).toBe(201);
  const id = String(opened.body.id);
  const escalated = await api(w.owner, 'POST', `/api/cases/${id}/messages`, {
    as: 'master',
    body: 'Re-export every old file, or only the new ones?',
    waitOn: { role: 'owner' },
    options: [{ label: 'Only the new ones' }, { label: 'Re-export all' }],
    recommendation: 'Only the new ones',
  });
  expect(escalated.status, JSON.stringify(escalated.body)).toBe(200);
  return id;
}

const questionState = async (id: string) =>
  (
    await rows<{ status: string; by: string | null; chosen: string | null }>(sql`
      SELECT status, steps->-1->>'answeredBy' AS by, steps->-1->>'chosenOptionId' AS chosen
        FROM agent_questions WHERE id = ${id}::uuid`)
  )[0];
const caseState = async (id: string) =>
  (
    await rows<{ waiting: string | null; last: string | null }>(sql`
      SELECT c.waiting_on_role AS waiting,
             (SELECT m.body FROM case_messages m WHERE m.case_id = c.id ORDER BY m.seq DESC LIMIT 1) AS last
        FROM cases c WHERE c.id = ${id}::uuid`)
  )[0];

beforeAll(async () => {
  await w.openAgent();
  [room] = (await roomsOfProject(w.projectId)) as (typeof room)[];
  await rows(sql`
    INSERT INTO assistant_speaker_links (source, external_namespace, external_id, external_label, user_id, confirmed_via)
    VALUES ('rocketchat', ${namespaceFromServerUrl(w.stand.serverUrl)}, ${OWNER_ID}, 'alice', ${w.ownerId}, 'channel_email_match')
    ON CONFLICT DO NOTHING`);
}, 120_000);

afterAll(() => w.stop());

describe('a reply in the decision thread is recorded against the ask a door posted there', () => {
  it('a raise carrying a question: the reply answers that question, as the person who wrote it', async () => {
    const q = await question();
    await registerVenueAsks(room, 'T-raise', id17(1), venueItemsOf([`question:${q}`]));
    expect(await takeThreadReply(reply('T-raise', 'Yes', 'u-stranger'))).toBe(false);
    expect(await questionState(q)).toMatchObject({ status: 'open' });
    expect(await takeThreadReply(reply('T-raise', 'Yes'))).toBe(true);
    expect(await questionState(q)).toMatchObject({
      status: 'answered',
      by: w.ownerId,
      chosen: 'yes',
    });
  });

  it("the reminder's post: a reply quoting nothing under a post asking several records nothing; one quoting a post asking one records it there", async () => {
    const q = await question();
    const c = await caseOnOwner();
    await registerVenueAsks(
      room,
      'T-morning',
      id17(2),
      venueItemsOf([`question:${q}`, `case:${c}`]),
    );
    expect(await takeThreadReply(reply('T-morning', 'Only the new ones'))).toBe(false);
    const quotingBoth = `[ ](https://chat.test/group/x?msg=${id17(2)}) Only the new ones`;
    expect(await takeThreadReply(reply('T-morning', quotingBoth))).toBe(false);
    expect(await questionState(q)).toMatchObject({ status: 'open' });
    expect(await caseState(c)).toMatchObject({ waiting: 'owner' });
    await registerVenueAsks(room, 'T-morning', id17(3), venueItemsOf([`case:${c}`]));
    await registerVenueAsks(
      room,
      'T-morning',
      id17(4),
      venueItemsOf([`question:${q}`, 'release:0.4.0']),
    );
    const quotingCase = `[ ](https://chat.test/group/x?msg=${id17(3)}) Only the new ones`;
    expect(await takeThreadReply(reply('T-morning', quotingCase))).toBe(true);
    expect(await caseState(c)).toEqual({ waiting: null, last: 'Only the new ones' });
    expect(await questionState(q)).toMatchObject({ status: 'open' });
  });

  it("the reminder's direct message to one owner: the reply answers the one wait it names", async () => {
    const q = await question();
    await registerVenueAsks(room, 'T-direct', id17(5), venueItemsOf([`question:${q}`]));
    expect(await takeThreadReply(reply('T-elsewhere', 'No'))).toBe(false);
    expect(await takeThreadReply(reply('T-direct', 'No'))).toBe(true);
    expect(await questionState(q)).toMatchObject({ status: 'answered', chosen: 'no' });
  });
});
