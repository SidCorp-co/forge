// @direct-test-of packages/core/src/issues/park-owed.ts
import { describe, expect, it } from 'vitest';
import { holdWaitsOnAPerson, issuesNamedBy, parkOwedBy, personNamedBy } from './park-owed.js';

const base = {
  awaitsMerge: false,
  prefixes: ['ISS', 'EPOD'],
  ownSeq: 63,
  shipped: new Set<number>(),
};

describe('who owes the question a park mints (ISS-1127)', () => {
  it('a resource is the master’s, whatever its words', () => {
    expect(
      parkOwedBy({ ...base, waitingKind: 'needs_resource', needs: 'forge ISS-1125 deployed' }),
    ).toMatchObject({ blockerKind: 'master_or_peer' });
    expect(
      parkOwedBy({ ...base, waitingKind: 'needs_resource', needs: 'a GitLab token' }).blockerKind,
    ).toBe('master_or_peer');
  });

  it('another issue named in what would settle it is the master’s, naming it', () => {
    const owed = parkOwedBy({ ...base, waitingKind: 'needs_answer', needs: 'EPOD-70 landed' });
    expect(owed.blockerKind).toBe('master_or_peer');
    expect(owed.because).toContain('EPOD-70');
  });

  it('a shipped issue named in what would settle it is a reference: a person still owes the act (ISS-1292)', () => {
    const needs = 'Upgrade forge-runner to a build at or after ISS-1259 (89e77c22)';
    const shipped = new Set([1259]);
    for (const waitingKind of ['needs_decision', 'needs_answer'] as const) {
      const owed = parkOwedBy({ ...base, waitingKind, needs, shipped });
      expect(owed.blockerKind).toBe('human');
      expect(owed.because).toContain('the park gave no party, so the owner is asked');
      expect(owed.because).toContain('ISS-1259');
    }
    // one shipped and one not: the one not landed is still the master's to follow
    const mixed = parkOwedBy({
      ...base,
      waitingKind: 'needs_decision',
      needs: 'ISS-1259 shipped and EPOD-70 landed',
      shipped,
    });
    expect(mixed).toEqual({
      blockerKind: 'master_or_peer',
      because: 'it waits on EPOD-70 to land; the master follows',
    });
  });

  it('an open issue named in a decision park is still a wait the master follows', () => {
    const owed = parkOwedBy({ ...base, waitingKind: 'needs_decision', needs: 'ISS-1259 landed' });
    expect(owed.blockerKind).toBe('master_or_peer');
    expect(owed.because).toContain('ISS-1259');
  });

  it('a park naming the orchestrator or the operator is a person’s question, whatever its kind', () => {
    for (const waitingKind of ['needs_resource', 'needs_decision', 'needs_answer'] as const) {
      const owed = parkOwedBy({
        ...base,
        waitingKind,
        needs: 'the orchestrator grants a read-only role on the production database',
      });
      expect(owed.blockerKind).toBe('human');
      expect(owed.because).toContain('orchestrator');
    }
    expect(
      parkOwedBy({ ...base, waitingKind: 'needs_resource', needs: 'an operator account' })
        .blockerKind,
    ).toBe('human');
    // a resource that names neither stays the master's to get
    expect(
      parkOwedBy({ ...base, waitingKind: 'needs_resource', needs: 'a test account' }).blockerKind,
    ).toBe('master_or_peer');
  });

  it('a park naming the BA or another non-owner party is asked of that party, never the owner (ISS-1865)', () => {
    for (const waitingKind of ['needs_answer', 'needs_decision', 'needs_resource'] as const) {
      for (const needs of [
        'the BA confirms the leave policy',
        'the business analyst signs off the wording',
        'the project manager picks a date',
      ]) {
        const owed = parkOwedBy({ ...base, waitingKind, needs });
        expect(owed.blockerKind).toBe('master_or_peer');
        expect(owed.because).toContain('it waits on');
      }
    }
  });

  it('a park naming the owner still reaches the owner, also beside the BA (ISS-1865)', () => {
    for (const needs of [
      'the owner decides the payroll rule',
      'the BA drafts it and the owner decides',
    ]) {
      expect(parkOwedBy({ ...base, waitingKind: 'needs_decision', needs }).blockerKind).toBe(
        'human',
      );
    }
  });

  it('lookalike words name no party (ISS-1865)', () => {
    for (const needs of ['ready by 5 pm', 'the bar is raised', 'a tba date']) {
      expect(parkOwedBy({ ...base, waitingKind: 'needs_answer', needs }).blockerKind).toBe('human');
    }
  });

  it('the orchestrator named beside the BA is still a person’s question (ISS-1865)', () => {
    expect(
      parkOwedBy({
        ...base,
        waitingKind: 'needs_resource',
        needs: 'the BA asks the orchestrator for a role',
      }).blockerKind,
    ).toBe('human');
  });

  it('its own merge mark answers it', () => {
    expect(
      parkOwedBy({ ...base, awaitsMerge: true, waitingKind: 'needs_answer' }).blockerKind,
    ).toBe('machine');
  });

  it('an answer or a decision a person owes stays theirs, its own key included', () => {
    for (const needs of [
      undefined,
      '',
      'the group ISS-63 mirrors',
      'which of REQ-12 or FB-30 first',
    ])
      expect(parkOwedBy({ ...base, waitingKind: 'needs_decision', needs })).toEqual({
        blockerKind: 'human',
        because: 'the park gave no party, so the owner is asked',
      });
  });

  it('no party stated and the words name none: the question says the owner is the default', () => {
    for (const needs of [
      'Tuyen confirms the store opening hours',
      'the owner confirms the wording',
      'someone confirms the opening hours',
    ]) {
      const owed = parkOwedBy({ ...base, waitingKind: 'needs_answer', needs });
      expect(owed).toEqual({
        blockerKind: 'human',
        because: 'the park gave no party, so the owner is asked',
      });
      expect(owed.because.split(' ').length).toBeLessThanOrEqual(12);
    }
  });
});

describe('the issue keys a park’s words name', () => {
  it('reads only its project’s prefixes, never a requirement, a feedback or a criterion', () => {
    expect(
      issuesNamedBy('ISS-1125, EPOD-7, REQ-12, FB-3, BC-1, XISS-4, ISS-063', base.prefixes, 63),
    ).toEqual(['ISS-1125', 'EPOD-7']);
  });

  it('names each once, and nothing with no prefix', () => {
    expect(issuesNamedBy('ISS-9 then ISS-9', base.prefixes, 1)).toEqual(['ISS-9']);
    expect(issuesNamedBy('ISS-9', [], 1)).toEqual([]);
  });
});

describe('a park that names who owes it (ISS-1863)', () => {
  const askedOf = { userId: 'u-tuyen', name: 'Tuyen' };

  it('is that person’s alone, even where its words name the orchestrator or a resource', () => {
    for (const waitingKind of ['needs_answer', 'needs_resource'] as const) {
      const owed = parkOwedBy({
        ...base,
        waitingKind,
        needs: 'the orchestrator grants a read-only production role',
        askedOf,
      });
      expect(owed).toMatchObject({ blockerKind: 'human', askedOfUserId: 'u-tuyen' });
      expect(owed.because).toContain('Tuyen owes it');
    }
  });

  it('a park naming nobody still asks every writer, and its own merge mark still answers it', () => {
    expect(
      parkOwedBy({ ...base, waitingKind: 'needs_answer', needs: 'a yes or no' }),
    ).not.toHaveProperty('askedOfUserId');
    expect(parkOwedBy({ ...base, awaitsMerge: true, askedOf }).blockerKind).toBe('machine');
  });
});

describe('a park that states whom it waits on (ISS-1865)', () => {
  const needs = 'The BA confirms the wording; the owner does not need to answer this';

  it('routes by the stated party and never reads the words, the judge’s phrasings included', () => {
    const cases: Array<[string, 'ba' | 'person' | 'peer' | 'master']> = [
      [needs, 'ba'],
      ['The designer supplies the icon set for the toolbar', 'person'],
      ['The customer sends the logo files', 'person'],
      ['Tuyen confirms the store opening hours', 'person'],
      ['the owner is not the one to ask', 'peer'],
    ];
    for (const [words, party] of cases) {
      const owed = parkOwedBy({
        ...base,
        waitingKind: 'needs_answer',
        needs: words,
        waitsOn: { party },
      });
      expect(owed.blockerKind, words).toBe('master_or_peer');
      expect(owed.because).toContain('no owner is asked');
      expect(owed.because).not.toContain('guessed from');
    }
  });

  it('shows the name it was given, and the owner stated is asked as the owner', () => {
    expect(
      parkOwedBy({ ...base, needs: 'x', waitsOn: { party: 'person', who: 'Tuyen' } }),
    ).toMatchObject({
      because: expect.stringContaining('it waits on Tuyen, no project member'),
      waitsOnName: 'Tuyen',
    });
    expect(parkOwedBy({ ...base, needs: 'the BA drafts it', waitsOn: { party: 'owner' } })).toEqual(
      { blockerKind: 'human', because: 'it waits on the owner, who owes it' },
    );
  });

  it('with no party stated, the words are only a fallback and the question says which word it read', () => {
    const ba = parkOwedBy({ ...base, waitingKind: 'needs_answer', needs: 'the BA confirms it' });
    expect(ba.blockerKind).toBe('master_or_peer');
    expect(ba.because).toBe('guessed from "BA" in needs: it waits on the BA');
    const orch = parkOwedBy({ ...base, waitingKind: 'needs_resource', needs: 'the orchestrator' });
    expect(orch.because).toContain('guessed from "orchestrator"');
  });

  it('a stated party does not outrank the park’s own merge mark or a named member', () => {
    expect(parkOwedBy({ ...base, awaitsMerge: true, waitsOn: { party: 'ba' } }).blockerKind).toBe(
      'machine',
    );
    expect(
      parkOwedBy({
        ...base,
        askedOf: { userId: 'u', name: 'Tuyen' },
        waitsOn: { party: 'owner' },
      }).askedOfUserId,
    ).toBe('u');
  });

  it('the boundary: a plain park whose words name no party and state none stays a person’s', () => {
    expect(
      parkOwedBy({
        ...base,
        waitingKind: 'needs_decision',
        needs: 'The pricing page goes live at 5 pm.',
      }).blockerKind,
    ).toBe('human');
  });
});

// ISS-1936 (L-364): the checks that fail where a park is classified by its words wrongly. A stated
// party or a named member outranks every one of these; they are the fallback, and it says so.
describe('the answerer rules (ISS-1936, ISS-1863, L-364)', () => {
  const people = ['Tuyen', 'Nguy\u1ec5n V\u0103n An'];
  const asOwner = { blockerKind: 'human' } as const;

  it('1. only the explicitly selected answerer is asked, whatever the wording suggests', () => {
    const askedOf = { userId: 'u-owner', name: 'the owner' };
    for (const needs of [
      'The BA confirms the wording',
      'Tuyen confirms the hours',
      'the customer replies',
    ]) {
      const owed = parkOwedBy({ ...base, waitingKind: 'needs_answer', needs, askedOf, people });
      expect(owed).toMatchObject({ ...asOwner, askedOfUserId: 'u-owner' });
    }
    for (const waitsOn of [{ party: 'ba' as const }, { party: 'person' as const, who: 'Tuyen' }]) {
      const owed = parkOwedBy({
        ...base,
        waitingKind: 'needs_answer',
        needs: 'the owner decides',
        waitsOn,
        people,
      });
      expect(owed.blockerKind).toBe('master_or_peer');
    }
    const owner = parkOwedBy({
      ...base,
      waitingKind: 'needs_answer',
      needs: 'the BA confirms',
      waitsOn: { party: 'owner' },
      people,
    });
    expect(owner.blockerKind).toBe('human');
  });

  it('2. with none selected, Tuyen, a designer, a customer or the BA are the master’s follow-up, never the owner’s Needs you, even where the owner is said not to need to answer', () => {
    for (const needs of [
      'The BA to confirm the wording; the owner does not need to answer this',
      'The designer sends the new mockup, no owner input needed',
      'The customer confirms the address; not the owner',
      'Tuyen confirms the store opening hours',
      'Tuy\u1ec1n confirms the store opening hours; the owner need not answer',
      'a person with the BA role approves',
    ]) {
      const owed = parkOwedBy({ ...base, waitingKind: 'needs_answer', needs, people });
      expect(owed.blockerKind, needs).toBe('master_or_peer');
      expect(owed.because).toMatch(/^guessed from "/);
    }
  });

  it('2. a direct request for the owner still reaches the owner, beside any other party', () => {
    for (const needs of [
      'the owner decides which wording',
      'The BA drafts and the owner approves',
      'Tuyen needs the owner to approve the budget',
    ]) {
      expect(
        parkOwedBy({ ...base, waitingKind: 'needs_decision', needs, people }).blockerKind,
        needs,
      ).toBe('human');
    }
  });

  it('a name that is no member, and a name inside a longer word, name nobody', () => {
    expect(
      parkOwedBy({ ...base, waitingKind: 'needs_answer', needs: 'Tuyenx confirms', people })
        .blockerKind,
    ).toBe('human');
    expect(personNamedBy('Nguyen Van An confirms', people)).toBe('Nguy\u1ec5n V\u0103n An');
    expect(personNamedBy('an', ['an'])).toBeNull();
  });
});

describe('a hold kept on a person leaves the stale clock (ISS-1936 criterion 3)', () => {
  it('a hold naming the designer, a member or a negated owner waits on a person; one naming the master does not', () => {
    expect(holdWaitsOnAPerson({ reason: 'the designer sends the mockup' })).toBe(true);
    expect(holdWaitsOnAPerson({ reason: 'Tuyen confirms the hours' }, ['Tuyen'])).toBe(true);
    expect(holdWaitsOnAPerson({ reason: 'the owner does not need to answer; the BA does' })).toBe(
      true,
    );
    expect(holdWaitsOnAPerson({ reason: 'the owner does not need to answer this' })).toBe(false);
    expect(holdWaitsOnAPerson({ reason: 'retry after the deploy' })).toBe(false);
    expect(holdWaitsOnAPerson({ reason: 'retry after the deploy', waitsOn: 'master' })).toBe(false);
  });
});

describe('a park that names a member is that member’s, never the master’s (ISS-1863 c3)', () => {
  const members = [{ userId: 'u-tuyen', name: 'Tuyền' }]; // i18n-allow: a member's display name as the chat shows it
  const named = { ...base, waitingKind: 'needs_decision' as const, members };

  it('a stated person naming a member is asked of that member', () => {
    const owed = parkOwedBy({
      ...named,
      needs: 'ISS-14 hours',
      waitsOn: { party: 'person', who: 'Tuyen' },
    });
    expect(owed).toMatchObject({ blockerKind: 'human', askedOfUserId: 'u-tuyen' });
  });

  it('words naming the member with no party stated are asked of that member', () => {
    const owed = parkOwedBy({
      ...named,
      needs: 'Tuyen decides the opening hours; the owner is not asked',
    });
    expect(owed).toMatchObject({ blockerKind: 'human', askedOfUserId: 'u-tuyen' });
  });

  it('a role with no member, a stated master and a stated owner keep their reading', () => {
    const kind = (waitsOn: { party: 'ba' | 'master' | 'owner'; who?: string }) =>
      parkOwedBy({ ...named, needs: 'x', waitsOn });
    expect(kind({ party: 'ba', who: 'the BA' }).blockerKind).toBe('master_or_peer');
    expect(kind({ party: 'master', who: 'Tuyen' }).blockerKind).toBe('master_or_peer');
    expect(kind({ party: 'owner' })).toEqual({
      blockerKind: 'human',
      because: 'it waits on the owner, who owes it',
    });
  });
});

// Live-judge fails of dev.1131 (ISS-1936 c1 c2, ISS-1863 c1 c2): each plants what the judge planted.
describe('who is asked, named by account (ISS-1936, ISS-1863)', () => {
  const owner = { userId: 'u-owner', name: 'Owner' };
  const members = [
    { userId: 'u-tuyen', name: 'tuyendtb' },
    { userId: 'u-lan', name: 'Lan Pham' },
  ];
  const parked = { ...base, waitingKind: 'needs_decision' as const, owner, members };

  it('a stated owner is asked of the owner alone, never of every writer', () => {
    expect(parkOwedBy({ ...parked, needs: 'x', waitsOn: { party: 'owner' } })).toMatchObject({
      blockerKind: 'human',
      askedOfUserId: 'u-owner',
    });
  });

  it('a park that gave no party asks the owner by name, not every writer', () => {
    expect(parkOwedBy({ ...parked, needs: 'a yes or no' })).toMatchObject({
      blockerKind: 'human',
      askedOfUserId: 'u-owner',
    });
  });

  it('a recorded product decider owes a decision no party was stated for', () => {
    const owed = parkOwedBy({ ...parked, needs: 'the shift codes', decider: members[0] });
    expect(owed).toMatchObject({ blockerKind: 'human', askedOfUserId: 'u-tuyen' });
    expect(owed.because).toContain('product decider');
  });

  it('a member with no display name is matched by the account that names them', () => {
    for (const needs of ['tuyendtb decides this', 'ask tuyendtb@sidcorp.co', 'u-tuyen decides']) {
      expect(parkOwedBy({ ...parked, needs }), needs).toMatchObject({ askedOfUserId: 'u-tuyen' });
    }
  });

  it('any wording that says the owner is not to be asked puts nothing to the owner', () => {
    for (const needs of [
      'The customer to choose the size; do not ask the owner.',
      'The BA to choose the export columns. The owner should not be asked.',
      'The designer decides the shift codes. The owner must not be asked.',
      'The customer picks the size, without asking the owner.',
      'The BA to choose the size without asking the owner',
      'BA Tuyen decides this. The owner has ruled that he must not be asked.',
    ]) {
      const owed = parkOwedBy({ ...parked, needs, members: [] });
      expect(owed.blockerKind, needs).toBe('master_or_peer');
    }
    expect(
      parkOwedBy({
        ...parked,
        needs: 'Tuyen decides the shift codes. The owner must not be asked.',
        members: [{ userId: 'u-tuyen', name: 'Tuyen' }],
      }),
    ).toMatchObject({ blockerKind: 'human', askedOfUserId: 'u-tuyen' });
    expect(parkOwedBy({ ...parked, needs: 'do not ask the BA, ask the owner' }).blockerKind).toBe(
      'human',
    );
    expect(parkOwedBy({ ...parked, needs: 'the owner decides, not the BA' }).blockerKind).toBe(
      'human',
    );
  });
});

describe('a decision on the product is the decider’s, never the owner’s by default (ISS-2112)', () => {
  const members = [{ userId: 'u-tuyen', name: 'tuyendtb' }];
  const parked = {
    ...base,
    waitingKind: 'needs_decision' as const,
    owner: { userId: 'u-owner', name: 'Owner' },
    members,
  };

  it('a park that says the owner on a needs_decision wait, with a decider named, asks the decider', () => {
    const owed = parkOwedBy({
      ...parked,
      decider: members[0],
      waitingKind: 'needs_decision',
      waitsOn: { party: 'owner' },
    });
    expect(owed).toMatchObject({ blockerKind: 'human', askedOfUserId: 'u-tuyen' });
    expect(owed.because).toContain('decider');
  });

  it('a park that names the owner as a person, or waits on something that is no decision, still asks the owner', () => {
    expect(
      parkOwedBy({
        ...parked,
        decider: members[0],
        waitingKind: 'needs_decision',
        waitsOn: { party: 'owner', who: 'Chuong' },
      }),
    ).toMatchObject({ askedOfUserId: 'u-owner' });
    expect(
      parkOwedBy({
        ...parked,
        decider: members[0],
        waitingKind: 'needs_resource',
        waitsOn: { party: 'owner' },
      }),
    ).toMatchObject({ askedOfUserId: 'u-owner' });
  });
});

describe('a negation that is not about the owner leaves the owner asked (ISS-1936)', () => {
  it('"no approval is needed" and "a reason is not required" are not the owner being spared', () => {
    for (const needs of [
      'The BA asked the owner to confirm that no approval is needed below 500,000 VND.',
      'Customer refunds: the owner decides whether a reason is not required.',
      'The designer asked the owner which colour; nothing else is needed',
    ]) {
      const owed = parkOwedBy({ ...base, waitingKind: 'needs_decision', needs });
      expect(owed.blockerKind, needs).toBe('human');
    }
  });
});

// ISS-2282 c4, c36, c54: who a pause names, read as the judge planted it on 0.4.0-dev.1186 and dev.1190.
describe('a pause that names a person is that person’s wait, the owner by name included (ISS-2282)', () => {
  const owner = { userId: 'u-owner', name: 'Chuong Le', handle: 'chuongld' };
  const members = [{ userId: 'u-tuyen', name: 'Tuyen' }];
  const resource = { ...base, waitingKind: 'needs_resource' as const, owner, members };

  it('c54 (a): a resource pause naming the owner by name, or stating a person of that name, is put to the owner', () => {
    const scan = 'chuongld scans the camera once at the device';
    for (const owed of [
      parkOwedBy({ ...resource, needs: scan }),
      parkOwedBy({ ...resource, needs: 'one scan by Chuong Le at the device' }),
      parkOwedBy({ ...resource, needs: scan, waitsOn: { party: 'person', who: 'chuongld' } }),
      parkOwedBy({ ...resource, needs: 'the owner scans the camera once at the device' }),
    ]) {
      expect(owed).toMatchObject({ blockerKind: 'human', askedOfUserId: 'u-owner' });
    }
  });

  it('c36: the OK of a named person who is no member reads as waiting on them, and says no member matches', () => {
    const stated = parkOwedBy({
      ...resource,
      waitingKind: 'needs_decision',
      needs: 'the OK of thanhnh on the node change',
      waitsOn: { party: 'person', who: 'thanhnh' },
    });
    expect(stated).toMatchObject({ blockerKind: 'master_or_peer', waitsOnName: 'thanhnh' });
    expect(stated.because).toContain('no project member');
    // the sidcorp-mail ISS-62 words: the owner named beside a non-member is the owner's
    const words = parkOwedBy({ ...resource, needs: 'the OK of thanhnh or chuongld' });
    expect(words).toMatchObject({ blockerKind: 'human', askedOfUserId: 'u-owner' });
  });

  it('c4: the sid-sso ISS-21 shape and a stated admin are a person’s, said back by name', () => {
    const iss21 = parkOwedBy({
      ...resource,
      needs: 'An admin sends a real SID invite; the invitee sets a password.',
    });
    expect(iss21).toMatchObject({ blockerKind: 'master_or_peer', waitsOnName: 'the admin' });
    const stated = parkOwedBy({
      ...resource,
      needs: 'x',
      waitsOn: { party: 'person', who: 'an admin' },
    });
    expect(stated).toMatchObject({ waitsOnName: 'an admin' });
    expect(stated.because).toContain('an admin, no project member');
  });

  it('the boundary: a resource naming nobody stays the master’s with no name, and an admin page names nobody', () => {
    for (const needs of [
      'a GitLab token',
      'access to the admin page',
      'the owner is not needed; a token',
    ]) {
      const owed = parkOwedBy({ ...resource, needs });
      expect(owed, needs).toMatchObject({ blockerKind: 'master_or_peer' });
      expect(owed.waitsOnName, needs).toBeUndefined();
    }
  });
});
