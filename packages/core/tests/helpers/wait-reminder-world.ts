// The world a morning wait reminder is judged in (ISS-1343, ISS-1499): an operations room the
// organization shares, a project asking waits of its owner, and what the agent is handed each morning.
// A test file opens it once and reads its room, thread and clock from `state`.

import { sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { db } from '../../src/db/client.js';
import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/namespace.js';
import { fireWaitReminders, forgetSettledMornings } from '../../src/support/wait-reminder.js';
import { warmRoomsOfDevice } from '../../src/support/warm.js';
import { api } from './api.js';
import { settleOutbox } from './ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestIssue,
  createTestProject,
  rows,
} from './factories.js';
import { type AgentWorld, OWNER_ID } from './support-agent-world.js';
import type { Turn } from './support-world.js';

export const HOUR = 3_600_000;
const BABO = {
  name: 'babo',
  persona: 'You are Babo. You coordinate Forge and delivery for the team.',
  grants: ['read'],
};

export type Handed = { thread: string; text: string };

export const linkOf = (note: string, n: number) =>
  note
    .split('\n')
    .find((l) => l.startsWith(`${n}. `))
    ?.match(/link: (\S+)/)?.[1] ?? '';

export function reminderWorld(w: AgentWorld) {
  /** `morning` is 08:00 in Ho Chi Minh City (01:00 UTC) on the latest morning already past. */
  const state = { ops: '', opsBinding: '', slug: '', issueId: '', morning: new Date() };

  async function open(): Promise<void> {
    await w.openAgent();
    state.ops = w.stand.rid3;
    [{ slug: state.slug } = { slug: '' }] = await rows<{ slug: string }>(
      sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
    );
    const [home] = await rows<{ org_id: string }>(
      sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
    );
    // the organization's shared operations room, bound by a sibling as forge binds Forge-Communicate
    const sibling = await createTestProject(w.ownerId, { orgId: String(home?.org_id) });
    await addProjectMember(sibling.id, w.ownerId, 'owner');
    // the sibling's room session runs on the world's box, as forge's Forge-Communicate session does
    const [device] = await rows<{ device_id: string }>(
      sql`SELECT device_id FROM runners WHERE project_id = ${w.projectId}::uuid LIMIT 1`,
    );
    const deviceId = String(device?.device_id);
    await bindTestRunner(sibling.id, deviceId);
    await db.execute(sql`UPDATE runners SET last_seen_at = now() WHERE device_id = ${deviceId}`);
    const rc = await api(w.owner, 'POST', '/api/integration-connections', {
      provider: 'rocketchat',
      displayName: 'Babo',
      config: { serverUrl: w.stand.serverUrl, role: BABO },
      secrets: { authToken: w.stand.bot.authToken, userId: w.stand.bot.userId },
      bindings: [
        {
          projectId: sibling.id,
          role: 'service',
          target: { provider: 'rocketchat', rids: [state.ops], operations: { scope: 'forge' } },
        },
      ],
    });
    expect(rc.status, JSON.stringify(rc.body)).toBe(201);
    const connection = String((rc.body.connection as { id: string }).id);
    const [b] = await rows<{ id: string }>(
      sql`SELECT id FROM integration_bindings WHERE connection_id = ${connection}::uuid`,
    );
    state.opsBinding = String(b?.id);
    await settleOutbox();
    await warmRoomsOfDevice(deviceId);
    await w.settleWarm();
    await db.execute(
      sql`UPDATE project_config_documents SET document = document - 'technicalChannel', revision = revision + 1 WHERE project_id = ${w.projectId}`,
    );
    // the project's owner is alice on the chat server, by a confirmed link: the reminder mentions her
    await db.execute(sql`
    INSERT INTO assistant_speaker_links (source, external_namespace, external_id, external_label, user_id, confirmed_via)
    VALUES ('rocketchat', ${namespaceFromServerUrl(w.stand.serverUrl)}, ${OWNER_ID}, 'alice', ${w.ownerId}, 'channel_email_match')`);
    const now = new Date();
    state.morning = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 1),
    );
    if (state.morning > now) state.morning = new Date(state.morning.getTime() - 24 * HOUR);
    state.issueId = (
      await createTestIssue(w.projectId, w.ownerId, 7901, {
        status: 'in_progress',
        createdAt: new Date(state.morning.getTime() - 48 * HOUR),
      })
    ).id;
  }

  const ask = async (prompt: string, at: Date): Promise<string> => {
    const asked = await api(w.owner, 'POST', '/api/questions', {
      issueId: state.issueId,
      prompt,
      options: [
        {
          id: 'yes',
          label: 'Ship it',
          authority: 'writer',
          bindsTo: 'project',
          executedBy: 'agent',
        },
        {
          id: 'no',
          label: 'Hold it',
          authority: 'writer',
          bindsTo: 'project',
          executedBy: 'agent',
        },
      ],
      recommendedOptionId: 'yes',
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const id = String(asked.body.id);
    // asked at `at`: its round and its row carry the time the Needs you read ages it by
    await db.execute(sql`
      UPDATE agent_questions
         SET created_at = ${at.toISOString()}::timestamptz,
             steps = (SELECT jsonb_agg(CASE WHEN s ? 'askedAt'
                        THEN jsonb_set(s, '{askedAt}', to_jsonb(${at.toISOString()}::text)) ELSE s END)
                        FROM jsonb_array_elements(steps) s)
       WHERE id = ${id}::uuid`);
    return id;
  };

  const answer = (id: string) =>
    api(w.owner, 'POST', `/api/questions/${id}/answer`, { round: 1, optionId: 'yes' });

  /** Run one morning: the agent answers each reminder handed with `write(note)`, its outcomes kept. */
  async function runMorning(
    at: Date,
    write: (note: Handed, turn: Turn) => Promise<Record<string, unknown> | null>,
  ): Promise<{ handed: Handed[]; outs: Record<string, unknown>[] }> {
    await w.settleWarm();
    const handed: Handed[] = [];
    const outs: Record<string, unknown>[] = [];
    let done = 0;
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from !== 'forge' || !m.thread.startsWith('check:waits-')) continue;
        handed.push({ thread: m.thread, text: m.text });
        const finding = await write({ thread: m.thread, text: m.text }, turn);
        if (finding) outs.push(await act({ action: 'check_result', check: m.thread, ...finding }));
        done += 1;
      }
    };
    forgetSettledMornings();
    const fired = await fireWaitReminders(at);
    await expect.poll(() => done, { timeout: 20_000 }).toBe(fired);
    return { handed, outs };
  }

  /** The thread the shared room's binding records for the project. */
  async function projectThread(): Promise<string> {
    const [row] = await rows<{ thread: string | null }>(sql`
      SELECT config #>> ${`{operations,threads,${state.ops},${state.slug}}`}::text[] AS thread
        FROM integration_bindings WHERE id = ${state.opsBinding}::uuid`);
    return String(row?.thread);
  }

  return { state, open, ask, answer, runMorning, projectThread };
}
