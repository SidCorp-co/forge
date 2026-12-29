// @direct-test-of packages/core/drizzle/migrations/0767_a_projects_tier_policy_is_a_validated_teaching_text_it_can_roll_back.sql
// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/drizzle/migrations/0774_the_dispatch_guide_asks_a_plain_words_name_of_every_run_declared.sql
// @direct-test-of packages/core/drizzle/migrations/0775_a_room_message_goes_through_the_threads_receiver_before_it_is_answered.sql
// @direct-test-of packages/core/drizzle/migrations/0787_a_box_write_is_recorded_with_its_tier_and_the_guides_teach_the_tier.sql
// @direct-test-of packages/core/drizzle/migrations/0812_the_monitoring_guide_names_the_host_memory_and_cpu_pressure_rule_kinds.sql
// @direct-test-of packages/core/drizzle/migrations/0814_the_direct_dispatch_guide_says_how_a_new_master_session_frees_a_run_an_earlier_session_left.sql
// @direct-test-of packages/core/drizzle/migrations/0821_the_judging_guide_teaches_one_roster_call_per_shipped_release.sql
// @direct-test-of packages/core/drizzle/migrations/0822_the_builder_master_and_judge_guides_teach_only_calls_their_doors_accept.sql
// @direct-test-of packages/core/drizzle/migrations/0850_a_batch_judge_is_declared_once_over_every_issue_it_judges.sql
// @direct-test-of packages/core/drizzle/migrations/0853_the_agent_setup_guide_says_which_sessions_reach_the_project_over_rest.sql
// @direct-test-of packages/core/drizzle/migrations/0878_the_master_rooms_guide_teaches_recording_an_ask_so_it_is_not_put_again.sql
// @direct-test-of packages/core/drizzle/migrations/0882_the_master_rooms_guide_names_the_owed_list_and_the_thread_read.sql
// @direct-test-of packages/core/drizzle/migrations/0899_the_master_rooms_guide_teaches_a_promise_waiting_on_an_issue.sql
// @direct-test-of packages/core/drizzle/migrations/0908_the_master_rooms_guide_teaches_recording_an_earlier_post_as_a_questions_ask.sql

import { randomUUID } from 'node:crypto';
import { TIER_POLICY_SLUG } from '@forge/contracts/tiers';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seededTeaching } from '../../src/knowledge/teaching-seed.fixture.js';
import { REQUIRED_TEACHING } from '../../src/knowledge/teaching-slugs.js';
import {
  groundBefore,
  type MigrationDb,
  type MigrationGround,
} from '../helpers/migration-ground.js';

const POLICY = '0767_a_projects_tier_policy_is_a_validated_teaching_text_it_can_roll_back';
const GUIDES = '0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages';
const NAMED = '0774_the_dispatch_guide_asks_a_plain_words_name_of_every_run_declared';
const RECEIVER = '0775_a_room_message_goes_through_the_threads_receiver_before_it_is_answered';
const TAUGHT_BY_0775 = 'guide-room-receiver';
/** Texts core requires that a migration after these first teaches; none is held yet where these run. */
const TAUGHT_BY_0889 = ['guide-release-flow', 'guide-release-flow-repair'];
const TIER_RULE = '0787_a_box_write_is_recorded_with_its_tier_and_the_guides_teach_the_tier';
const HOST_KINDS = '0812_the_monitoring_guide_names_the_host_memory_and_cpu_pressure_rule_kinds';
const LEFT_RUN =
  '0814_the_direct_dispatch_guide_says_how_a_new_master_session_frees_a_run_an_earlier_session_left';
const DOORS_ACCEPT = '0822_the_builder_master_and_judge_guides_teach_only_calls_their_doors_accept';
const ONE_JUDGE = '0850_a_batch_judge_is_declared_once_over_every_issue_it_judges';
const CHECKOUT_PICTURE =
  '0823_the_master_rooms_guide_teaches_a_checkout_picture_posted_by_its_path';
const ASK_RECORDED = '0878_the_master_rooms_guide_teaches_recording_an_ask_so_it_is_not_put_again';
const OWED_LIST = '0882_the_master_rooms_guide_names_the_owed_list_and_the_thread_read';
const ISSUE_WAIT = '0899_the_master_rooms_guide_teaches_a_promise_waiting_on_an_issue';
const POST_ASKED =
  '0908_the_master_rooms_guide_teaches_recording_an_earlier_post_as_a_questions_ask';
const WHICH_SESSION = '0853_the_agent_setup_guide_says_which_sessions_reach_the_project_over_rest';
const TIERS = { allows: { staging: { configure: true } } };

type Entry = { slug: string; title: string; body: string; version: number; summary?: string };
type Snapshot = {
  id: string;
  state: string;
  previous_id: string | null;
  entries: Record<string, Entry>;
};

let m: MigrationDb;
let userId: string;
let orgId: string;

/** Each case on a copy of the database as it stood before `tag`, one user and one org in it. */
function standingBefore(tag: string) {
  let ground: MigrationGround;
  beforeAll(async () => {
    ground = await groundBefore(tag);
  }, 120_000);
  afterAll(async () => {
    await ground.drop();
  });
  beforeEach(async () => {
    m = await ground.fresh();
    userId = randomUUID();
    orgId = randomUUID();
    await m.sql`INSERT INTO users (id, email, password_hash, kind) VALUES (${userId}, ${`${userId}@forge.test`}, '!x', 'human')`;
    await m.sql`INSERT INTO organizations (id, slug, name, is_personal, created_by) VALUES (${orgId}, ${`org-${orgId.slice(0, 8)}`}, 'Org', false, ${userId})`;
  });
  afterEach(async () => {
    await m.drop();
  });
}

async function project(document: Record<string, unknown>): Promise<string> {
  const id = randomUUID();
  await m.sql`INSERT INTO projects (id, slug, name, org_id, created_by) VALUES (${id}, ${`p-${id.slice(0, 8)}`}, 'P', ${orgId}, ${userId})`;
  await m.sql`INSERT INTO project_policies (project_id, document, revision, updated_by) VALUES (${id}, ${m.sql.json(document as never)}, 4, ${userId})`;
  return id;
}
const snapshots = (projectId: string) => m.sql<Snapshot[]>`
  SELECT id, state, previous_id, entries FROM teaching_snapshots WHERE project_id = ${projectId} ORDER BY created_at`;
const platform = async (): Promise<Record<string, Entry>> => {
  const [row] = await m.sql<Snapshot[]>`
    SELECT entries FROM teaching_snapshots WHERE org_id IS NULL AND project_id IS NULL AND state = 'active'`;
  if (!row) throw new Error('no active platform snapshot');
  return row.entries;
};
const setPlatform = (entries: Record<string, Entry>) => m.sql`
  UPDATE teaching_snapshots SET entries = ${m.sql.json(entries as never)}
  WHERE org_id IS NULL AND project_id IS NULL AND state = 'active'`;

const unheld = (entries: Record<string, Entry>) =>
  REQUIRED_TEACHING.filter((slug) => !TAUGHT_BY_0889.includes(slug) && !entries[slug]?.body);

describe('0767: the tier policy moves into the project teaching snapshot', () => {
  standingBefore(POLICY);

  it('moves the block whole over the texts already held, and leaves the document without it', async () => {
    const id = await project({ version: 1, qa: { mode: 'x' }, tiers: TIERS });
    const text = { slug: 'guide-qa', title: 'QA', body: 'ours', version: 3 };
    const [held] = await m.sql<{ id: string }[]>`
      INSERT INTO teaching_snapshots (org_id, project_id, state, entries, reason, created_by, activated_at, activated_by)
      VALUES (${orgId}, ${id}, 'active', ${m.sql.json({ 'guide-qa': text } as never)}, 'ours', ${userId}, now(), ${userId})
      RETURNING id`;
    await m.migrate();
    const rows = await snapshots(id);
    expect(rows.find((r) => r.id === held?.id)?.state).toBe('superseded');
    const active = rows.filter((r) => r.state === 'active');
    expect(active).toHaveLength(1);
    expect(active[0]?.previous_id).toBe(held?.id);
    expect(active[0]?.entries['guide-qa']).toEqual(text);
    expect(JSON.parse(active[0]?.entries[TIER_POLICY_SLUG]?.body ?? '')).toEqual(TIERS);
    const [policy] = await m.sql<{ document: unknown; revision: number }[]>`
      SELECT document, revision FROM project_policies WHERE project_id = ${id}`;
    expect(policy).toEqual({ document: { version: 1, qa: { mode: 'x' } }, revision: 5 });
  });

  it('leaves a project with no block untouched', async () => {
    const id = await project({ version: 1 });
    await m.migrate();
    expect(await snapshots(id)).toEqual([]);
  });
});

describe('0768: every guide moves into the platform teaching snapshot', () => {
  standingBefore(GUIDES);

  it('leaves one text core requires to a later migration, and gives a text already held its summary only', async () => {
    const before = await platform();
    await m.migrate();
    const after = await platform();
    expect(unheld(after)).toEqual([TAUGHT_BY_0775]);
    const monitoring = before['guide-monitoring'];
    expect(monitoring).toBeDefined();
    expect(after['guide-monitoring']).toEqual({ ...monitoring, summary: expect.any(String) });
    expect(after['guide-room-reply']?.body).toContain('the chore stays with us');
  });

  it('keeps an administrator’s texts: an edited room agent guide is not re-cut, an unknown slug is as it was', async () => {
    const before = await platform();
    const first = before['guide-room-agent'] as Entry;
    const edited = { ...first, body: 'edited here', version: 2 };
    const own = { slug: 'house-rule', title: 'House rule', body: 'ours', version: 1 };
    const reply = { ...(before['guide-room-reply'] as Entry), body: 'our shape', version: 2 };
    await setPlatform({
      ...before,
      'guide-room-agent': edited,
      'guide-room-reply': reply,
      'house-rule': own,
    });
    await m.migrate();
    const after = await platform();
    expect(after['guide-room-agent']).toMatchObject(edited);
    expect(after['guide-room-agent-answering']?.body).toBe(
      before['guide-room-agent-answering']?.body,
    );
    expect(after['house-rule']).toEqual(own);
    expect(after['guide-room-reply']).toMatchObject(reply);
    expect(unheld(after)).toEqual([TAUGHT_BY_0775]);
  });

  it('re-cuts the room agent guide where all of it is still as it was seeded', async () => {
    const before = await platform();
    await m.migrate();
    const after = await platform();
    const answering = 'guide-room-agent-answering';
    expect(after[answering]?.body).not.toBe(before[answering]?.body);
    expect(after['guide-room-agent-record']?.body).toBeTruthy();
  });
});

describe('0774: the dispatch guide asks a name of every run declared', () => {
  standingBefore(NAMED);

  it('teaches the name on both pages and leaves every other text as it was', async () => {
    const before = await platform();
    await m.migrate();
    const after = await platform();
    expect(after['guide-dispatch']?.body).toContain('**Name every run you declare**');
    expect(after['guide-dispatch-direct']?.body).toContain('with a `--name` in');
    const changed = Object.keys(after).filter((k) => after[k]?.body !== before[k]?.body);
    expect(changed.sort()).toEqual(['guide-dispatch', 'guide-dispatch-direct']);
    expect(changed.map((k) => after[k]?.version)).toEqual([26, 26]);
  });

  it('keeps a page an administrator wrote, and still teaches the other', async () => {
    const before = await platform();
    const edited = { ...(before['guide-dispatch'] as Entry), body: 'our wave', version: 26 };
    await setPlatform({ ...before, 'guide-dispatch': edited });
    await m.migrate();
    const after = await platform();
    expect(after['guide-dispatch']).toEqual(edited);
    expect(after['guide-dispatch-direct']?.version).toBe(26);
  });
});

describe('0775: the room receiver is taught by the platform snapshot', () => {
  standingBefore(RECEIVER);

  it('leaves no text core requires unheld, and every other text as it was', async () => {
    const before = await platform();
    await m.migrate();
    const { [TAUGHT_BY_0775]: receiver, ...others } = await platform();
    expect(unheld({ ...others, [TAUGHT_BY_0775]: receiver as Entry })).toEqual([]);
    expect(receiver?.summary).toBeTruthy();
    expect(others).toEqual(before);
  });

  it('keeps the text an administrator wrote first', async () => {
    const own = { slug: TAUGHT_BY_0775, title: 'Ours', body: 'our receiver', version: 3 };
    await setPlatform({ ...(await platform()), [TAUGHT_BY_0775]: own });
    await m.migrate();
    expect((await platform())[TAUGHT_BY_0775]).toEqual(own);
  });
});

describe('0787: the guides teach the tier, and that a box is development', () => {
  standingBefore(TIER_RULE);
  const script = 'guide-script-schedules';
  const boxes = 'guide-boxes';

  it('replaces the two pages still as 0768 seeded them, and no other text', async () => {
    const before = await platform();
    expect(before[script]?.body).toContain('Never write production');
    expect(before[boxes]?.body).toContain('Never start a private headless browser');
    await m.migrate();
    const after = await platform();
    expect(after[script]?.body).not.toContain('Never write production');
    expect(after[script]?.body).toContain('the tier decides a write');
    expect(after[boxes]?.body).not.toContain('Never start a private headless browser');
    expect(after[boxes]?.body).toContain(
      'A box is development unless the project declares otherwise',
    );
    expect({ ...after, [script]: null, [boxes]: null }).toEqual({
      ...before,
      [script]: null,
      [boxes]: null,
    });
  });

  it('leaves a page an administrator has since written as theirs, and still replaces the other', async () => {
    const before = await platform();
    const theirs = { ...(before[boxes] as Entry), body: 'ours', version: 10 };
    await setPlatform({ ...before, [boxes]: theirs });
    await m.migrate();
    const after = await platform();
    expect(after[boxes]).toEqual(theirs);
    expect(after[script]?.body).toContain('the tier decides a write');
  });
});

describe('0812: the monitoring guide names the host memory and CPU pressure rule kinds', () => {
  standingBefore(HOST_KINDS);
  const guide = 'guide-monitoring';

  it('adds both kinds to the list while it reads as seeded, and changes no other text', async () => {
    const before = await platform();
    expect(before[guide]?.body).not.toContain('memory_available_below');
    await m.migrate();
    const after = await platform();
    expect(after[guide]?.body).toContain(
      '`disk_free_below` (node_exporter, 0..1), `memory_available_below`',
    );
    expect(after[guide]?.body).toContain('`cpu_pressure_above`');
    expect(after[guide]?.version).toBe((before[guide]?.version ?? 0) + 1);
    expect({ ...after, [guide]: null }).toEqual({ ...before, [guide]: null });
  });

  it('leaves a guide an administrator has since written as theirs', async () => {
    const before = await platform();
    const theirs = { ...(before[guide] as Entry), body: 'ours', version: 9 };
    await setPlatform({ ...before, [guide]: theirs });
    await m.migrate();
    expect((await platform())[guide]).toEqual(theirs);
  });
});

describe('0814: the direct dispatch guide says how a new master session frees a run an earlier one left', () => {
  standingBefore(LEFT_RUN);
  const guide = 'guide-dispatch-direct';

  it('teaches the successor close and the builder named first, and changes no other text', async () => {
    const before = await platform();
    expect(before[guide]?.body).not.toContain('A run an earlier session of this project declared');
    await m.migrate();
    const after = await platform();
    expect(after[guide]?.body).toContain('A run an earlier session of this project declared');
    expect(after[guide]?.body).toContain('`--cut-off`');
    expect(after[guide]?.version).toBe((before[guide]?.version ?? 0) + 1);
    expect({ ...after, [guide]: null }).toEqual({ ...before, [guide]: null });
  });

  it('leaves a guide an administrator has since written as theirs', async () => {
    const before = await platform();
    const theirs = { ...(before[guide] as Entry), body: 'ours', version: 9 };
    await setPlatform({ ...before, [guide]: theirs });
    await m.migrate();
    expect((await platform())[guide]).toEqual(theirs);
  });
});

describe('0823: the master rooms guide teaches a checkout picture posted by its path', () => {
  standingBefore(CHECKOUT_PICTURE);
  const guide = 'guide-forge-master-rooms';

  it('names the master-posts attachments act for a checkout picture, and changes no other text', async () => {
    const before = await platform();
    expect(before[guide]?.body).not.toContain('"target":"checkout"');
    await m.migrate();
    const after = await platform();
    expect(after[guide]?.body).toContain('post by `attachments` of `master-posts`');
    expect(after[guide]?.body).toContain('{"target":"checkout","path"}');
    expect(after[guide]?.version).toBe((before[guide]?.version ?? 0) + 1);
    expect({ ...after, [guide]: null }).toEqual({ ...before, [guide]: null });
  });

  it('leaves a guide an administrator has since written as theirs', async () => {
    const before = await platform();
    const theirs = { ...(before[guide] as Entry), body: 'ours', version: 9 };
    await setPlatform({ ...before, [guide]: theirs });
    await m.migrate();
    expect((await platform())[guide]).toEqual(theirs);
  });
});

describe('0875: the master rooms guide teaches recording an ask, so it is not put again', () => {
  standingBefore(ASK_RECORDED);
  const guide = 'guide-forge-master-rooms';

  it('names `asks` for an open question and drops "ask again", changing no other text', async () => {
    const before = await platform();
    expect(before[guide]?.body).toContain('Unanswered, you ask again; never silent.');
    await m.migrate();
    const after = await platform();
    expect(after[guide]?.body).toContain('an open one named in `asks`');
    expect(after[guide]?.body).not.toContain('Unanswered, you ask again');
    expect(after[guide]?.body).toContain('{"target":"checkout","path"}');
    expect(after[guide]?.version).toBe((before[guide]?.version ?? 0) + 1);
    expect({ ...after, [guide]: null }).toEqual({ ...before, [guide]: null });
  });

  it('leaves a guide an administrator has since written as theirs', async () => {
    const before = await platform();
    const theirs = { ...(before[guide] as Entry), body: 'ours', version: 9 };
    await setPlatform({ ...before, [guide]: theirs });
    await m.migrate();
    expect((await platform())[guide]).toEqual(theirs);
  });
});

describe('0882: the master rooms guide names the owed list and the thread read', () => {
  standingBefore(OWED_LIST);
  const guide = 'guide-forge-master-rooms';

  it('names the owed list beside the settle, within the page budget, changing no other text', async () => {
    const before = await platform();
    expect(before[guide]?.body).not.toContain('support/master-owed');
    await m.migrate();
    const after = await platform();
    expect(after[guide]?.body).toContain('`GET projects/<projectId>/support/master-owed`');
    expect(after[guide]?.body).toContain('an open one named in `asks`');
    expect(Buffer.byteLength(after[guide]?.body ?? '')).toBeLessThanOrEqual(16_384);
    expect(after[guide]?.version).toBe((before[guide]?.version ?? 0) + 1);
    expect({ ...after, [guide]: null }).toEqual({ ...before, [guide]: null });
  });
});

describe('0898: the master rooms guide teaches a promise waiting on an issue (FB-1739)', () => {
  standingBefore(ISSUE_WAIT);
  const guide = 'guide-forge-master-rooms';

  it('names `waitsOn` on a promise told when an issue ships, within the page budget, changing no other text', async () => {
    const before = await platform();
    expect(before[guide]?.body).not.toContain('issue ISS-12 live');
    await m.migrate();
    const after = await platform();
    expect(after[guide]?.body).toContain('`promise: { what, dueInHours, waitsOn }`');
    expect(after[guide]?.body).toContain('`waitsOn: "issue ISS-12 live"`, or `closed`');
    expect(after[guide]?.body).toContain('`GET projects/<projectId>/support/master-owed`');
    expect(Buffer.byteLength(after[guide]?.body ?? '')).toBeLessThanOrEqual(16_384);
    expect(after[guide]?.version).toBe((before[guide]?.version ?? 0) + 1);
    expect({ ...after, [guide]: null }).toEqual({ ...before, [guide]: null });
  });

  it('leaves a guide an administrator has since written as theirs', async () => {
    const before = await platform();
    const theirs = { ...(before[guide] as Entry), body: 'ours', version: 9 };
    await setPlatform({ ...before, [guide]: theirs });
    await m.migrate();
    expect((await platform())[guide]).toEqual(theirs);
  });
});

describe('0908: the master rooms guide teaches recording an earlier post as a question’s ask (ISS-2282 c49)', () => {
  standingBefore(POST_ASKED);
  const guide = 'guide-forge-master-rooms';

  it('names the asks door for a post that already put the question, within the page budget, changing no other text', async () => {
    const before = await platform();
    expect(before[guide]?.body).not.toContain('master-posts/<messageId>/asks');
    await m.migrate();
    const after = await platform();
    expect(after[guide]?.body).toContain(
      '`POST projects/<projectId>/support/master-posts/<messageId>/asks { asks }`',
    );
    expect(after[guide]?.body).toContain('`waitsOn: "issue ISS-12 live"`, or `closed`');
    expect(Buffer.byteLength(after[guide]?.body ?? '')).toBeLessThanOrEqual(16_384);
    expect(after[guide]?.version).toBe((before[guide]?.version ?? 0) + 1);
    expect({ ...after, [guide]: null }).toEqual({ ...before, [guide]: null });
  });

  it('leaves a guide an administrator has since written as theirs', async () => {
    const before = await platform();
    const theirs = { ...(before[guide] as Entry), body: 'ours', version: 9 };
    await setPlatform({ ...before, [guide]: theirs });
    await m.migrate();
    expect((await platform())[guide]).toEqual(theirs);
  });
});

// ISS-2285: a seed replaces an entry only at the version it names, so one naming the wrong version is
// skipped in silence and every test reading the seed still passes; each is held on a real database.
describe('0821 and 0822: every guide text they seed reaches a database the earlier ones built', () => {
  standingBefore(DOORS_ACCEPT);
  const taught = [
    'guide-qa',
    'guide-dispatch',
    'guide-dispatch-direct',
    'guide-issue-flow',
    'guide-issue-flow-build',
    'guide-issue-flow-land',
    'guide-issue-flow-prove',
  ];

  it(`leaves each entry reading as ${DOORS_ACCEPT} seeds it, keeping what 0814 added`, async () => {
    await m.migrate();
    const after = await platform();
    const seeded = seededTeaching(DOORS_ACCEPT);
    for (const slug of taught) expect(after[slug]?.body, slug).toBe(seeded.get(slug)?.body);
    expect(after['guide-dispatch-direct']?.body).toContain(
      'A run an earlier session of this project declared',
    );
  });

  it('leaves a guide an administrator has since written as theirs', async () => {
    const before = await platform();
    const theirs = { ...(before['guide-qa'] as Entry), body: 'ours', version: 40 };
    await setPlatform({ ...before, 'guide-qa': theirs });
    await m.migrate();
    expect((await platform())['guide-qa']).toEqual(theirs);
  });
});

describe('0850: the three guides that teach a batch judge reach a database built before it', () => {
  standingBefore(ONE_JUDGE);

  it('leaves each reading as it seeds it', async () => {
    await m.migrate();
    const after = await platform();
    const seeded = seededTeaching(ONE_JUDGE);
    for (const slug of ['guide-qa', 'guide-dispatch', 'guide-dispatch-direct']) {
      expect(after[slug]?.body, slug).toBe(seeded.get(slug)?.body);
    }
  });
});

describe('0853: the agent-setup text reaches a database the earlier seeds built (ISS-2285)', () => {
  standingBefore(WHICH_SESSION);
  const guide = 'guide-agent-setup';

  it('replaces the entry one version behind with the seeded text, and no other', async () => {
    const before = await platform();
    await m.migrate();
    const after = await platform();
    expect(after[guide]?.body).toBe(seededTeaching().get(guide)?.body);
    expect(after[guide]?.version).toBe((before[guide]?.version ?? 0) + 1);
    expect(after[guide]?.body).not.toBe(before[guide]?.body);
  });
});
