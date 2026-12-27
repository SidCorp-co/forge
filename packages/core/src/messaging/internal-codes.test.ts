import { describe, expect, it } from 'vitest';
import {
  FORGE_KEY_PREFIXES,
  internalCodeRefusals,
  internalCodesIn,
  keyPrefixesOf,
  UNREACHABLE_PLACE_PATTERN,
} from './internal-codes.js';

// ISS-1107: a token is an issue key only when its prefix is one Forge issues, never for its shape,
// so a store's order number with a letter prefix (FB-565, RIV-68493) passes, and ISS-123 does not.
describe('internalCodesIn: issue keys are read by the prefixes Forge issues', () => {
  const prefixes = keyPrefixesOf(['AF', 'FP2'], []);

  it('passes an order number whose prefix no Forge record carries', () => {
    expect(internalCodesIn('Orders RIV-68493 and RIV-68340 shipped.', prefixes)).toEqual([]);
  });

  it.each(['ISS-123', 'FB-565', 'REQ-77', 'MK-10', 'BC-8', 'L-65', 'AF-12', 'FP2-3'])(
    'refuses %s, a key Forge issues',
    (key) => {
      expect(internalCodesIn(`See ${key} please.`, prefixes)).toEqual([
        { kind: 'issue key', quote: key },
      ]);
    },
  );

  it('refuses a key in any case the shape takes, never a word that only ends in one', () => {
    expect(internalCodesIn('ISS-123', prefixes)).toHaveLength(1);
    expect(internalCodesIn('MISS-123 and BISS-4', prefixes)).toEqual([]);
  });

  it('passes a code the project declared its own, and still refuses the other prefixes', () => {
    const declared = keyPrefixesOf(['AF'], ['FB']);
    expect(internalCodesIn('Order FB-68493', declared)).toEqual([]);
    expect(internalCodesIn('ISS-123 FB-68493', declared)).toEqual([
      { kind: 'issue key', quote: 'ISS-123' },
    ]);
  });

  it('reads a declared code by its prefix whatever case it was written in', () => {
    expect(internalCodesIn('AF-1', keyPrefixesOf(['AF'], ['af']))).toEqual([]);
  });

  it('carries the prefixes core mints for its own records', () => {
    expect([...FORGE_KEY_PREFIXES].sort()).toEqual(['BC', 'FB', 'ISS', 'L', 'MK', 'REQ']);
  });

  it("the refusal of a key names the door a project's own code goes through", () => {
    const [refusal] = internalCodeRefusals('ISS-123', 'a room', prefixes);
    expect(refusal?.rule).toBe('SUPPORT_INTERNAL_CODE');
    expect(refusal?.shape).toMatch(/userFacingCodes/);
  });
});

// ISS-1249: the technical channel's line once opened with a header naming the asking room and
// thread by id ("[slug | ask] from <rid>, thread <id>:"); the screen now reads the whole line, and
// that header is refused by its rule while the plain lead that replaced it passes
describe('internalCodesIn: the technical channel line', () => {
  const prefixes = keyPrefixesOf([], []);
  const question = 'May I restart the worker during business hours?';

  it('refuses the old header, naming the room id and the question thread id it carried', () => {
    const old = `[epod | ask] from 6a598fcc8cac369c05add4eb, thread question-983f2034-5743-4ba2-a1dc-43633306db4d-1:\n${question}`;
    const refused = internalCodeRefusals(old, 'a line in the technical channel', prefixes);
    expect(new Set(refused.map((r) => r.rule))).toEqual(new Set(['SUPPORT_INTERNAL_CODE']));
    expect(refused.map((r) => r.quote)).toEqual(
      expect.arrayContaining(['6a598fcc8cac369c05add4eb', '983f2034', '43633306db4d']),
    );
    // each named by what it is, so an agent told to rewrite looks for the ids, not a commit
    expect(internalCodesIn(old, prefixes)).toEqual([
      { kind: 'chat room id', quote: '6a598fcc8cac369c05add4eb' },
      { kind: 'thread id', quote: '983f2034' },
      { kind: 'thread id', quote: '43633306db4d' },
    ]);
  });

  it('names a hex run by what holds it: a uuid, a room id, else a commit sha', () => {
    expect(
      internalCodesIn(
        'Project 0b1c2d3e-4f50-4a6b-9c8d-7e6f5a4b3c2d moved, fix at 35846ed3.',
        prefixes,
      ),
    ).toEqual([
      { kind: 'uuid', quote: '0b1c2d3e' },
      { kind: 'uuid', quote: '7e6f5a4b3c2d' },
      { kind: 'commit sha', quote: '35846ed3' },
    ]);
    const [refusal] = internalCodeRefusals('room 6a598fcc8cac369c05add4eb', 'a room', prefixes);
    expect(refusal?.why).toContain('chat room id "6a598fcc8cac369c05add4eb"');
    expect(refusal?.shape).toContain('room or thread id');
  });

  it('passes the plain lead: the project, what it needs, then the words', () => {
    expect(internalCodesIn(`epod asks: ${question}`, prefixes)).toEqual([]);
  });
});

// ISS-1343 c3: the morning reminder names each wait in plain words and opens it in one tap. The
// screen refused a bare issue link for its uuid while the link rule refused /issues/ISS-n, so no link
// passed both (2026-11-19). A Forge link behind words of its own passes: the reader never reads its
// target. A bare address, a code in the words, and another site's target are still read.
describe('internalCodesIn: a Forge link behind its own words (ISS-1343)', () => {
  const prefixes = keyPrefixesOf([], []);
  const DOC = '62cf7301-4edc-41bc-835c-520ca58c5346';
  const link = `https://forge.example.co/projects/catalog-api/issues/${DOC}`;

  it('reads nothing in the target of [words](a Forge page)', () => {
    expect(internalCodesIn(`Two workers wait: [the design queue](${link}).`, prefixes)).toEqual([]);
    expect(
      internalCodesIn(
        '[the sign-off](https://forge.example.co/projects/shop/requirements/REQ-2)',
        prefixes,
      ),
    ).toEqual([]);
  });

  it('still reads a bare address, the words of the link, and a target off Forge', () => {
    expect(internalCodesIn(`Open ${link}`, prefixes).map((c) => c.kind)).toContain('uuid');
    expect(internalCodesIn(`[ISS-113 workers](${link})`, prefixes)).toEqual([
      { kind: 'issue key', quote: 'ISS-113' },
    ]);
    expect(
      internalCodesIn('[the fix](https://git.example.co/shop/commit/30d310c)', prefixes),
    ).toEqual([{ kind: 'commit sha', quote: '30d310c' }]);
  });
});

// ISS-1567: the gwork master's technical post named a path on its box and a file:// link the owner
// could not open from the chat. A box path, a file link and a localhost link are internal text now;
// the way on is the record's web link, and a URL on the deployment's own web base passes whole.
describe('internalCodesIn: a place nobody in a room can open (ISS-1567)', () => {
  const prefixes = keyPrefixesOf([], []);
  const BOX = '/home/dev/forge-local-docs/ui-options/pick.html';
  const FILE = 'file:///home/dev/forge-local-docs/ui-options/pick.html';
  const LOCAL = 'http://127.0.0.1:8899/pick.html';
  const kindsOf = (text: string, base?: string) =>
    internalCodesIn(text, prefixes, base).map((c) => [c.kind, c.quote]);

  it('planted red: a box path, a file link and a localhost link are each named', () => {
    expect(kindsOf(`Mock-ups are at ${BOX} (or ${FILE}), served at ${LOCAL}.`)).toEqual([
      ['box file path', BOX],
      ['file link', FILE],
      ['localhost link', LOCAL],
    ]);
  });

  it.each([
    ['~/notes/a.md', 'box file path'],
    ['(see /tmp/judge/a.webm)', 'box file path'],
    ['localhost:5173/projects', 'localhost link'],
    ['http://localhost/app', 'localhost link'],
    ['https://127.0.0.1:8443', 'localhost link'],
  ])('reads %s', (text, kind) => {
    expect(internalCodesIn(text, prefixes).map((c) => c.kind)).toEqual([kind]);
  });

  it('passes an ordinary web link, an order path, a word that holds localhost, and a plain slash', () => {
    for (const text of [
      'See https://example.com/home/news and https://shop.example/tmp/cart.',
      'The localhost is where it runs, and a home/away match.',
      'Use and/or, 24/7, 3/4 of /dev notes and the /api route.',
    ]) {
      expect(internalCodesIn(text, prefixes)).toEqual([]);
    }
  });

  it('the refusal names the way on: the record’s web link', () => {
    const [refusal] = internalCodeRefusals(
      `Open ${FILE}`,
      'a post',
      prefixes,
      'https://forge.example',
    );
    expect(refusal?.rule).toBe('SUPPORT_INTERNAL_CODE');
    expect(refusal?.shape).toMatch(/link that record on the web base/);
  });

  it('the database reads the same words: one Postgres-safe pattern, no lookaround or word escape', () => {
    expect(UNREACHABLE_PLACE_PATTERN).not.toMatch(/\(\?<|\\b/);
    const re = new RegExp(UNREACHABLE_PLACE_PATTERN, 'i');
    expect([BOX, FILE, LOCAL].every((t) => re.test(`see ${t}`))).toBe(true);
    expect(re.test('https://example.com/home/news')).toBe(false);
  });
});

describe('internalCodesIn: a URL on the deployment’s own web base (ISS-1567)', () => {
  const prefixes = keyPrefixesOf([], []);
  const BASE = 'https://forge-dev.sidcorp.co';
  const link = `${BASE}/projects/gwork/issues/ISS-351`;
  const uuidLink = `${BASE}/projects/gwork/issues/62cf7301-4edc-41bc-835c-520ca58c5346`;

  it('passes the link whole, key or uuid in its path, as a bare address and behind words', () => {
    expect(internalCodesIn(`Open ${link} and ${uuidLink}.`, prefixes, BASE)).toEqual([]);
    expect(internalCodesIn(`[the item](${link})`, prefixes, `${BASE}/`)).toEqual([]);
  });

  it('planted red: before the base is known the same post is refused, and a bare key beside the link still is', () => {
    expect(internalCodesIn(`Open ${link}`, prefixes).map((c) => c.quote)).toContain('ISS-351');
    expect(internalCodesIn(`Open ${link}, that is ISS-351.`, prefixes, BASE)).toEqual([
      { kind: 'issue key', quote: 'ISS-351' },
    ]);
    expect(
      internalCodesIn('Open 62cf7301-4edc-41bc-835c-520ca58c5346', prefixes, BASE).map(
        (c) => c.kind,
      ),
    ).toContain('uuid');
  });

  it('reads another host, and a host that only starts with the base, whole', () => {
    for (const other of [
      'https://forge-dev.sidcorp.co.evil.example/projects/x/issues/ISS-351',
      'https://git.example.co/projects/x/issues/ISS-351',
      'https://forge-dev.sidcorp.com/projects/x/issues/ISS-351',
    ]) {
      expect(internalCodesIn(other, prefixes, BASE).map((c) => c.quote)).toContain('ISS-351');
    }
  });
});

// ISS-1567 c4: the screen passed an own-base link with the issue key in its path while the link rule
// still refused it ("never an issue key in the path"), so only the uuid form passed both. Both rules
// now read the key form as a link the web opens (ISS-1160); a hash route and a bare number stay refused.
describe('ISSUE_LINK_SHAPE: an own-base link by issue key passes whole (ISS-1567)', () => {
  const BASE = 'https://forge-dev.sidcorp.co';
  const prefixes = keyPrefixesOf([], []);
  const key = `${BASE}/projects/gwork/issues/ISS-351`;
  const run = async (text: string) => {
    const { ISSUE_LINK_SHAPE } = await import('./text-rules.js');
    return ISSUE_LINK_SHAPE.check(text, {} as never);
  };

  it('passes the key form, the uuid form and the screen together', async () => {
    expect(await run(`[the item](${key})`)).toEqual([]);
    expect(
      await run(`Open ${BASE}/projects/gwork/issues/62cf7301-4edc-41bc-835c-520ca58c5346`),
    ).toEqual([]);
    expect(internalCodesIn(`[the item](${key})`, prefixes, BASE)).toEqual([]);
    // issue-references-exist reads the same link as no malformed id, and no uuid to look up
    const { extractIssueClaims } = await import('./issue-tokens.js');
    expect(extractIssueClaims(`[the item](${key})`, prefixes)).toMatchObject({
      malformedUrlIds: [],
      urlIds: [],
    });
  });

  it('keeps refusing a hash route and a bare number in the path, and a bare key in prose', async () => {
    expect((await run(`${BASE}/#/projects/gwork/issues/ISS-351`)).length).toBe(1);
    expect((await run(`${BASE}/projects/gwork/issues/351`)).length).toBe(1);
    expect(internalCodesIn(`Open ${key}, that is ISS-351.`, prefixes, BASE)).toEqual([
      { kind: 'issue key', quote: 'ISS-351' },
    ]);
  });
});
