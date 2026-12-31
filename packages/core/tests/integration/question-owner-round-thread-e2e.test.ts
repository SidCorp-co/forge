import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token is sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import type { QuestionOrigin, QuestionStep } from '../../src/db/schema-questions.js';
import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/namespace.js';
import { rows } from '../helpers/factories.js';
import { AgentWorld, OWNER_ID } from '../helpers/support-agent-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/assistant/chat-room/question-destination.ts
// @direct-test-of packages/core/src/support/decision-venue.ts
//
// ISS-1627 (owner ruling 2026-12-06: the technical channel is Forge-Communicate): a round the
// project's owner is asked goes to the project's thread of the shared operations room and never to
// his direct message with the bot; a private round asked by anyone else keeps that person's direct
// room.

const w = new AgentWorld();
let chat: StandInRocketChat;
let resolve: typeof import('../../src/assistant/chat-room/question-destination.js').resolveQuestionDestination;

const step = (sensitive: boolean): QuestionStep =>
  ({
    round: 1,
    prompt: 'Which value?',
    ...(sensitive ? { sensitive: true } : {}),
  }) as unknown as QuestionStep;

/** A conversation in the project's own group, spoken by the chat account `by`. */
const askedBy = (by: string): QuestionOrigin => ({
  kind: 'conversation',
  adapter: 'rocketchat',
  venueId: `${namespaceFromServerUrl(chat.serverUrl)} ${chat.rid}`,
  conversationId: randomUUID(),
  windowId: null,
  anchorId: null,
  askedByUserId: null,
  askedByLabel: by,
  askedByKey: by,
});

const destination = (by: string, sensitive: boolean) =>
  resolve({
    questionId: randomUUID(),
    projectId: w.projectId,
    origin: askedBy(by),
    step: step(sensitive),
  });

beforeAll(async () => {
  await w.openAgent({ sharedRoom: true });
  chat = w.stand;
  ({ resolveQuestionDestination: resolve } = await import(
    '../../src/assistant/chat-room/question-destination.js'
  ));
  // bob's direct room is among the rooms the project binds, as a private round needs
  await rows(sql`
    UPDATE integration_bindings
    SET config = jsonb_set(config, '{rids}', (config->'rids') || to_jsonb(${'D-bob'}::text))
    WHERE connection_id = ${w.rcConnectionId}::uuid`);
}, 120_000);

afterAll(() => w.stop());

describe('ISS-1627: where a round goes by who is asked', () => {
  it("lands an owner's round in the project's thread of the shared room, not his direct message", async () => {
    const got = await destination(OWNER_ID, false);
    expect(got).toMatchObject({ kind: 'room', rid: chat.rid3, direct: false });
    expect(got.kind === 'room' && got.tmid).toBeTruthy();
  });

  it("refuses an owner's private round by name, and never opens his direct room", async () => {
    const got = await destination(OWNER_ID, true);
    expect(got.kind).toBe('unresolvable');
    expect(got.kind === 'unresolvable' && got.reason).toContain('secrets page');
  });

  it("keeps a private round of anyone else in that person's direct room", async () => {
    const got = await destination('u-bob', true);
    expect(got, JSON.stringify(got)).toMatchObject({ kind: 'room', rid: 'D-bob', direct: true });
  });

  // ISS-2112 c5 (ISS-2395 c5): a project asking its decisions in a thread opens no direct room
  it('refuses a private round by name, opening no direct room, where the project names a decision thread', async () => {
    const venue = { kind: 'thread', rid: chat.rid, tmid: 'T-decide' };
    await rows(sql`
      UPDATE project_config_documents
         SET document = document || jsonb_build_object('decisionVenue', ${JSON.stringify(venue)}::jsonb),
             revision = revision + 1
       WHERE project_id = ${w.projectId}::uuid`);
    try {
      const got = await destination('u-bob', true);
      expect(got.kind, JSON.stringify(got)).toBe('unresolvable');
      expect(got.kind === 'unresolvable' && got.reason).toContain('decisionVenue');
      expect(got.kind === 'unresolvable' && got.reason).toContain('secrets page');
      expect(await destination('u-bob', false)).toMatchObject({ kind: 'room', direct: false });
    } finally {
      await rows(sql`
        UPDATE project_config_documents SET document = document - 'decisionVenue', revision = revision + 1
         WHERE project_id = ${w.projectId}::uuid`);
    }
  });

  it("refuses an owner's round by name where the organization binds no operations room", async () => {
    await w.sharedRoomIs(false);
    try {
      const got = await destination(OWNER_ID, false);
      expect(got.kind).toBe('unresolvable');
      expect(got.kind === 'unresolvable' && got.reason).toContain('operations room');
    } finally {
      await w.sharedRoomIs(true);
    }
  });
});
