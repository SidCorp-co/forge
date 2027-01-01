// @direct-test-of packages/core/src/support/thread-fixture-export.ts
// @direct-test-of packages/core/tests/fixtures/room-threads/
// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/support/room-conduct.ts
// ISS-1524 criteria 1, 2 and 4: the export masks a planted credential and personal details (and refuses
// a secret shape it cannot mask), the committed synthetic fixtures are what the export makes of the
// planted thread, and the replay over them is green; a rule break planted in a fixture is red naming
// the thread and the rule.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { PLANTED, SYNTHETIC_ROWS } from './thread-fixture.fixture.js';
import {
  THREAD_FIXTURE_SCHEMA,
  type ThreadFixture,
  type ThreadRow,
  threadFixtureOf,
} from './thread-fixture.js';
import { boxPathIn, replayFindings, replayLine } from './thread-replay.js';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '../../tests/fixtures/room-threads');
const FILE = 'synthetic-login-rejected.json';

const exported = () =>
  threadFixtureOf({
    rows: SYNTHETIC_ROWS,
    roomKind: 'support',
    label: 'SYNTHETIC: a planted login thread, made by the export over invented data',
    synthetic: true,
  });

describe('the export masks (criterion 4)', () => {
  const json = JSON.stringify(exported());

  it('masks a planted credential', () => {
    expect(json).not.toContain(PLANTED.credential);
    expect(json).not.toContain('ghp_aB3d');
  });

  it('masks a planted email, phone number and name, in messages, handed-in facts and image names', () => {
    // the planted name's own words, and the first group of the planted number
    const spans = [PLANTED.email, PLANTED.phone, '0912', ...PLANTED.name.split(' ')];
    for (const planted of spans) {
      expect(json).not.toContain(planted);
    }
    expect(json).not.toContain('acct-planted-1');
    expect(json).not.toContain('chat-msg-planted-1');
    expect(json).not.toContain('planted-id');
  });

  it('keeps what a replay needs: order, aliases, the picture as a reference, the reply and its look', () => {
    const f = exported();
    expect(f.messages).toHaveLength(1);
    expect(f.messages[0]).toMatchObject({ id: 'm1', from: 'member-1', offsetSeconds: 0 });
    expect(f.messages[0]?.images).toEqual([
      { alias: 'image-1', mime: 'image/png', name: expect.any(String) },
    ]);
    expect(f.handedIn).toHaveLength(1);
    expect(f.replies[0]).toMatchObject({ id: 'r1', to: 'm1', turn: 'turn-1', looks: 1 });
    expect(f.masking.redactions.secret).toBeGreaterThan(0);
    expect(f.masking.redactions.email).toBeGreaterThan(0);
    expect(f.masking.redactions.number).toBeGreaterThan(0);
    expect(f.masking.redactions.name).toBeGreaterThan(0);
    expect(f.masking.text).toContain('scrubPersonalData');
  });

  it('refuses by name a thread whose secret survives the scrub, writing nothing', async () => {
    vi.resetModules();
    vi.doMock('@forge/observability', async (orig) => ({
      ...(await orig<typeof import('@forge/observability')>()),
      scrubPersonalData: (text: string) => ({
        text,
        redactions: { email: 0, number: 0, name: 0, secret: 0 },
      }),
    }));
    const unmasked = await import('./thread-fixture.js');
    expect(() =>
      unmasked.threadFixtureOf({
        rows: SYNTHETIC_ROWS,
        roomKind: 'support',
        label: 'x',
        synthetic: true,
      }),
    ).toThrow(/^the thread fixture's m1 text still holds a secret shape/);
    vi.doUnmock('@forge/observability');
  });
});

describe('the export masks a name that carries no label (ISS-1524)', () => {
  // planted names: a surname scrubPersonalData does not list, a given name alone, an English name
  const plantedNames = ['Khương Thị Mai', 'Tuấn', 'John Smith', 'Aroha Ngata']; // i18n-allow: planted Vietnamese and English names, to prove they are masked
  const row = (text: string): ThreadRow => ({
    kind: 'message_in',
    actorKind: 'member',
    actorKey: 'acct-planted-2',
    tool: null,
    input: { text },
    externalId: 'chat-msg-planted-2',
    turnId: null,
    createdAt: new Date(Date.UTC(2026, 0, 1, 9, 0, 0)),
  });
  const textsOf = (text: string) =>
    threadFixtureOf({ rows: [row(text)], roomKind: 'support', label: 'x', synthetic: true })
      .messages[0]?.text ?? '';

  it.each([
    'Cảm ơn Khương Thị Mai đã giúp em.', // i18n-allow: planted
    'Please ask John Smith and Aroha Ngata about the order.',
    'Chào em, gửi anh Tuấn giúp em nhé.', // i18n-allow: planted
  ])('masks every planted name in: %s', (text) => {
    const out = textsOf(text);
    for (const name of plantedNames) {
      for (const word of name.split(' ')) expect(out).not.toContain(word);
    }
  });

  it('keeps what is no name: a sentence opening, an acronym, a product term, a camel-case word', () => {
    expect(textsOf('The API of AdminHub on Forge rejects my sign-in. Please look.')).toBe(
      'The API of AdminHub on Forge rejects my sign-in. Please look.',
    );
  });

  it('counts the names it masked in the fixture’s own redactions', () => {
    const f = threadFixtureOf({
      rows: [row('Ask John Smith about it.')],
      roomKind: 'support',
      label: 'x',
      synthetic: true,
    });
    expect(f.masking.redactions.name).toBe(1);
    expect(f.masking.text).toContain('capitalised');
  });
});

describe('the synthetic fixtures (criterion 2)', () => {
  // regenerate with WRITE_ROOM_THREAD_FIXTURES=1; otherwise the committed file must be the export's output
  if (process.env.WRITE_ROOM_THREAD_FIXTURES === '1') {
    mkdirSync(DIR, { recursive: true });
    writeFileSync(join(DIR, FILE), `${JSON.stringify(exported(), null, 2)}\n`);
  }

  it('the committed file is what the export makes of the planted thread', () => {
    expect(JSON.parse(readFileSync(join(DIR, FILE), 'utf8'))).toEqual(exported());
  });

  const files = existsSync(DIR) ? readdirSync(DIR).filter((f) => f.endsWith('.json')) : [];
  it('has fixtures to replay', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)('%s: every recorded reply keeps the rules', (file) => {
    const fixture = JSON.parse(readFileSync(join(DIR, file), 'utf8')) as ThreadFixture;
    const found = replayFindings(file, fixture);
    expect(found.map(replayLine)).toEqual([]);
  });
});

describe('a rule break goes red naming the thread and the rule', () => {
  const broken = (text: string, looks = 1): ThreadFixture => {
    const f = exported();
    return {
      ...f,
      replies: [{ ...(f.replies[0] as ThreadFixture['replies'][number]), text, looks }],
    };
  };
  const rulesOf = (f: ThreadFixture) => replayFindings('thread-under-test', f).map((x) => x.rule);

  // owner 2026-12-04: length is no rule; a long, compliant reply is named by none
  it('a long compliant reply breaks no rule', () => {
    const long = `${'The page loads and the form is there and we are looking at it. '.repeat(8)}`;
    expect(rulesOf(broken(long))).toEqual([]);
  });

  it('one voice', () => {
    expect(rulesOf(broken('I handed it over to the master and the team will answer.'))).toEqual([
      'one_voice',
    ]);
  });

  it("ISS-2404 r73: a restart of the person's own product is no hand; a restart of ours still is", () => {
    const r73 =
      'Lesmers lacks 2 keys. Set them, restart `worker-order` and `cron-main`, then tell me and I will check the 75 waiting orders.';
    expect(rulesOf(broken(r73))).toEqual([]);
    for (const ours of [
      'A restart will bring it back.',
      'It came back after the session restarted.',
      'Was it restarted?',
      'I will restart the master.',
      'I will restart `forge-runner` now.',
    ]) {
      expect(rulesOf(broken(ours)), ours).toEqual(['one_voice']);
    }
  });

  it('ISS-2404 r139: a link to a secret slot naming a `curl` credential is no workaround; a parameter typed into the URL is', () => {
    const r139 =
      'The new key is kept on [the secrets page](https://forge-dev.example.com/projects/forge/settings?tab=secrets#slot-f3a0ee0b74f5) under the name `curl-s-h-authorization-credential`, usable now.';
    expect(rulesOf(broken(r139))).toEqual([]);
    expect(rulesOf(broken('Add ?tab=secrets to the end of the URL and reload.'))).toEqual([
      'no_ui_directions',
    ]);
  });

  it('no path on the box', () => {
    expect(rulesOf(broken('The picture is at /home/dev/shots/login.png.'))).toEqual([
      'no_box_path',
    ]);
    expect(boxPathIn('see https://app.example.com/home/dev')).toBeNull();
  });

  it('a look before a screen claim', () => {
    expect(rulesOf(broken('The sign-in button is visible again.', 0))).toEqual([
      'look_before_screen_claim',
    ]);
    const [finding] = replayFindings(
      'thread-under-test',
      broken('The sign-in button is visible.', 0),
    );
    expect(replayLine(finding as NonNullable<typeof finding>)).toMatch(
      /^thread thread-under-test reply r1 breaks look_before_screen_claim: /,
    );
  });

  it('refuses a file that is no fixture of this shape', () => {
    const f = { ...exported(), schema: 'other/1' } as unknown as ThreadFixture;
    expect(() => replayFindings('x', f)).toThrow(THREAD_FIXTURE_SCHEMA);
  });
});

describe('the export keeps the project’s own terms unmasked (ISS-1528)', () => {
  const row = (text: string): ThreadRow => ({
    kind: 'message_in',
    actorKind: 'member',
    actorKey: 'acct-planted-3',
    tool: null,
    input: { text },
    externalId: 'chat-msg-planted-3',
    turnId: null,
    createdAt: new Date(Date.UTC(2026, 0, 1, 9, 0, 0)),
  });
  const textOf = (text: string, terms?: string[]) =>
    threadFixtureOf({
      rows: [row(text)],
      roomKind: 'support',
      label: 'x',
      synthetic: true,
      ...(terms ? { terms } : {}),
    }).messages[0]?.text ?? '';
  const said = 'Open the Run Slots page of Mowment Portal, then ask Aroha Ngata.';

  it('planted red: with no term list a product and a place name are masked, the grader reads [name] [name]', () => {
    expect(textOf(said)).toBe('Open the [name] page of [name], then ask [name].');
  });

  it('keeps a listed term and a listed alias, and still masks the person beside them', () => {
    expect(textOf(said, ['Run Slots', 'chia slot', 'Mowment Portal'])).toBe(
      'Open the Run Slots page of Mowment Portal, then ask [name].',
    );
    // a term's alias is a term too; a person's name next to a term is masked on its own
    expect(textOf('Run Slots Aroha Ngata fixed it', ['Run Slots'])).toBe(
      'Run Slots [name] fixed it',
    );
  });

  it('leaves a name no term lists masked, and counts it', () => {
    const f = threadFixtureOf({
      rows: [row('Please ask Aroha Ngata about Run Slots.')],
      roomKind: 'support',
      label: 'x',
      synthetic: true,
      terms: ['Run Slots'],
    });
    expect(f.messages[0]?.text).toBe('Please ask [name] about Run Slots.');
    expect(f.masking.redactions.name).toBe(1);
    expect(f.masking.text).toContain('support.term');
  });
});
