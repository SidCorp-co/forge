// ISS-2046 criterion 1: the receiver was told by its turn prompt to record an incident and by its guide that every act but
// @direct-test-of packages/core/src/support/receiver-turn.ts
// @direct-test-of packages/core/drizzle/migrations/0786_the_room_receiver_records_an_incident_through_a_tree_door_and_the_reply_block_is_one_unit.sql

import { SUPPORT_TREE_DOORS } from '@forge/contracts/conversation-tree';
import { describe, expect, it } from 'vitest';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { INCIDENT_TEACHING } from './receiver-turn.js';
import { TREE_ACT_CARDS } from './tree-cards.js';

const guide = () => seededTeaching().get('guide-room-receiver')?.body ?? '';
const doorOf = (text: string) => /door: "(\w+)"/.exec(text)?.[1];

describe('the receiver is taught one way to record an incident', () => {
  it('the turn prompt names a door the tree has', () => {
    expect(SUPPORT_TREE_DOORS).toContain(doorOf(INCIDENT_TEACHING));
  });

  it('the guide that forbids other acts names the incident door as the exception, with the same door and signals', () => {
    const body = guide();
    expect(body).toContain(`door: "${doorOf(INCIDENT_TEACHING)}"`);
    for (const signal of ['complaint', 'answer_already_given', 'question_repeated']) {
      expect(INCIDENT_TEACHING + body).toContain(signal);
    }
    const refusal = /Any other action is refused([^.]*)\./.exec(body)?.[1] ?? '';
    expect(
      refusal,
      'a guide that refuses every other act must name the incident exception',
    ).toMatch(/incident/);
  });

  it('the tree card carries the same door', () => {
    expect(JSON.stringify(TREE_ACT_CARDS).replaceAll('\\"', '"')).toContain(
      `door "${doorOf(INCIDENT_TEACHING)}"`,
    );
  });
});
