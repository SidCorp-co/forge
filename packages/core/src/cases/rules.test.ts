import type { SayCaseRequest } from '@forge/contracts/cases';
import { describe, expect, it } from 'vitest';
import {
  type CaseFacts,
  cannotSayRefusal,
  notSeatedRefusal,
  resolvedRefusal,
  type Seat,
  sayMove,
  seatOf,
  seatTakenRefusal,
} from './rules.js';

const HOME = '11111111-1111-4111-8111-111111111111';
const PEER = '22222222-2222-4222-8222-222222222222';
const now = new Date('2026-12-03T10:00:00Z');

const seat = (role: Seat['role'], projectId = HOME): Seat => ({ role, projectId });
const facts = (over: Partial<CaseFacts> = {}): CaseFacts => ({
  projectId: HOME,
  state: 'open',
  waitingOn: null,
  seats: [
    seat('asker'),
    seat('room_agent'),
    seat('master'),
    seat('owner'),
    seat('peer_master', PEER),
  ],
  ...over,
});
const say = (over: Partial<SayCaseRequest> = {}): SayCaseRequest => ({
  as: 'master',
  body: 'what the master said',
  ...over,
});
const refused = (r: ReturnType<typeof sayMove>) => ('refusal' in r ? r.refusal : null);

describe('who may say', () => {
  it('refuses the asker by name: it speaks only through the room agent', () => {
    expect(cannotSayRefusal('asker')).toMatchObject({ code: 'CASE_ROLE_CANNOT_SAY', path: '/as' });
    expect(cannotSayRefusal('master')).toBeNull();
  });

  it('refuses a seat the case does not hold, naming the seats it has', () => {
    const r = notSeatedRefusal(
      facts({ seats: [seat('room_agent'), seat('master')] }),
      seat('owner'),
    );
    expect(r).toMatchObject({ code: 'CASE_SAYER_NOT_PARTICIPANT' });
    expect(r?.detail).toContain('room_agent');
  });

  it('refuses a say on a resolved case', () => {
    expect(resolvedRefusal(facts({ state: 'resolved' }))).toMatchObject({ code: 'CASE_RESOLVED' });
    expect(resolvedRefusal(facts())).toBeNull();
  });
});

describe('a seat names its project', () => {
  it('a peer master names another project, never the case own', () => {
    expect(seatOf({ role: 'peer_master' }, HOME, '/seat')).toMatchObject({
      refusal: { code: 'CASE_PEER_PROJECT_INVALID' },
    });
    expect(seatOf({ role: 'peer_master', projectId: HOME }, HOME, '/seat')).toMatchObject({
      refusal: { code: 'CASE_PEER_PROJECT_INVALID' },
    });
    expect(seatOf({ role: 'peer_master', projectId: PEER }, HOME, '/seat')).toEqual({
      seat: seat('peer_master', PEER),
    });
  });

  it('every other role acts for the case project, and another project is refused rather than read as it', () => {
    expect(seatOf({ role: 'master' }, HOME, '/as')).toEqual({ seat: seat('master') });
    expect(seatOf({ role: 'master', projectId: PEER }, HOME, '/as')).toMatchObject({
      refusal: { code: 'CASE_PEER_PROJECT_INVALID' },
    });
  });

  it('refuses a seat already on the case', () => {
    expect(seatTakenRefusal(facts(), seat('owner'))).toMatchObject({ code: 'CASE_SEAT_TAKEN' });
    expect(seatTakenRefusal(facts({ seats: [seat('master')] }), seat('owner'))).toBeNull();
  });
});

describe('the move a say makes', () => {
  it('a plain say on an open case moves nothing', () => {
    const r = sayMove(facts(), seat('master'), say(), now);
    expect(r).toMatchObject({ move: { move: 'say', state: 'open', waitingOn: null } });
  });

  it('waits on a seated seat', () => {
    const r = sayMove(
      facts(),
      seat('room_agent'),
      say({ as: 'room_agent', waitOn: { role: 'master' } }),
      now,
    );
    expect(r).toMatchObject({
      move: { move: 'wait', state: 'waiting', waitingOn: seat('master') },
    });
  });

  it('refuses waiting on itself, and on a seat the case does not hold', () => {
    expect(
      refused(sayMove(facts(), seat('master'), say({ waitOn: { role: 'master' } }), now)),
    ).toMatchObject({
      code: 'CASE_WAIT_TARGET_INVALID',
    });
    const bare = facts({ seats: [seat('room_agent'), seat('master')] });
    expect(
      refused(sayMove(bare, seat('master'), say({ waitOn: { role: 'owner' } }), now)),
    ).toMatchObject({
      code: 'CASE_WAIT_TARGET_INVALID',
    });
  });

  it('refuses waiting on and resolving at once, and a follow-up on a resolve', () => {
    expect(
      refused(
        sayMove(
          facts(),
          seat('master'),
          say({ waitOn: { role: 'owner' }, resolve: { outcome: 'x' } }),
          now,
        ),
      ),
    ).toMatchObject({ code: 'CASE_MOVE_CONFLICT' });
    expect(
      refused(
        sayMove(
          facts(),
          seat('master'),
          say({ resolve: { outcome: 'x' }, followUpAt: '2026-12-04T10:00:00Z' }),
          now,
        ),
      ),
    ).toMatchObject({ code: 'CASE_MOVE_CONFLICT' });
  });

  it('an escalation to the owner carries options and a recommendation', () => {
    const wait = { waitOn: { role: 'owner' as const } };
    expect(refused(sayMove(facts(), seat('master'), say(wait), now))).toMatchObject({
      code: 'CASE_ESCALATION_NEEDS_OPTIONS',
      path: '/options',
    });
    const options = [{ label: 'ship it' }, { label: 'hold it' }];
    expect(refused(sayMove(facts(), seat('master'), say({ ...wait, options }), now))).toMatchObject(
      {
        code: 'CASE_ESCALATION_NEEDS_OPTIONS',
        path: '/recommendation',
      },
    );
    expect(
      sayMove(facts(), seat('master'), say({ ...wait, options, recommendation: 'ship it' }), now),
    ).toMatchObject({ move: { state: 'waiting', waitingOn: seat('owner') } });
  });

  it('refuses a follow-up time that is not in the future', () => {
    expect(
      refused(sayMove(facts(), seat('master'), say({ followUpAt: '2026-12-03T10:00:00Z' }), now)),
    ).toMatchObject({
      code: 'CASE_FOLLOW_UP_PAST',
    });
    expect(
      sayMove(facts(), seat('master'), say({ followUpAt: '2026-12-03T10:00:01Z' }), now),
    ).toMatchObject({
      move: { followUpAt: new Date('2026-12-03T10:00:01Z') },
    });
  });

  it('resolving names its outcome, and clears the wait and the follow-up', () => {
    expect(refused(sayMove(facts(), seat('master'), say({ resolve: {} }), now))).toMatchObject({
      code: 'CASE_OUTCOME_REQUIRED',
    });
    expect(
      refused(sayMove(facts(), seat('master'), say({ resolve: { outcome: '' } }), now)),
    ).toMatchObject({
      code: 'CASE_OUTCOME_REQUIRED',
    });
    expect(
      sayMove(facts(), seat('master'), say({ resolve: { outcome: 'shipped in dev.900' } }), now),
    ).toEqual({
      move: {
        move: 'resolve',
        state: 'resolved',
        waitingOn: null,
        followUpAt: null,
        outcome: 'shipped in dev.900',
      },
    });
  });
});

describe('a case waiting on a seat', () => {
  const waiting = facts({ state: 'waiting', waitingOn: seat('master') });

  it("only the waited-on seat's say moves it", () => {
    for (const req of [
      say({
        as: 'room_agent',
        waitOn: { role: 'owner' },
        options: [{ label: 'a' }, { label: 'b' }],
        recommendation: 'a',
      }),
      say({ as: 'room_agent', resolve: { outcome: 'done' } }),
      say({ as: 'room_agent', followUpAt: '2026-12-04T10:00:00Z' }),
    ]) {
      expect(refused(sayMove(waiting, seat('room_agent'), req, now))).toMatchObject({
        code: 'CASE_NOT_YOURS_TO_MOVE',
      });
    }
  });

  // ISS-1853: the owner answered in the case's thread; his own cited message takes the case off his seat
  it("a room agent takes a case off the owner's seat only citing his own message in its thread (ISS-1853)", () => {
    const onOwner = facts({ state: 'waiting', waitingOn: seat('owner'), openedBy: 'room_agent' });
    const toMaster = say({ as: 'room_agent', waitOn: { role: 'master' } });
    const resolve = say({ as: 'room_agent', resolve: { outcome: 'he said keep it' } });
    // cited and verified: both the hand-on and the resolve move it
    const cited = { ...onOwner, ownerWord: { ok: true as const } };
    expect(sayMove(cited, seat('room_agent'), toMaster, now)).toMatchObject({
      move: { move: 'wait', waitingOn: seat('master') },
    });
    expect(sayMove(cited, seat('room_agent'), resolve, now)).toMatchObject({
      move: { move: 'resolve' },
    });
    // nothing cited: refused, naming what is missing
    const none = refused(sayMove(onOwner, seat('room_agent'), toMaster, now));
    expect(none).toMatchObject({ code: 'CASE_NOT_YOURS_TO_MOVE' });
    expect(none?.detail).toContain('ownerMessage');
    // cited but not his, or not in the case's thread: the gap is named
    const notHis = {
      ...onOwner,
      ownerWord: { ok: false as const, gap: 'm1 was written by @someone else' },
    };
    expect(refused(sayMove(notHis, seat('room_agent'), toMaster, now))).toMatchObject({
      code: 'CASE_NOT_YOURS_TO_MOVE',
      detail: expect.stringContaining('m1 was written by @someone else'),
    });
    // his word frees the seat, never a follow-up alone, never a wait on him again, never another case's seat
    expect(
      refused(
        sayMove(
          cited,
          seat('room_agent'),
          say({ as: 'room_agent', followUpAt: '2026-12-04T10:00:00Z' }),
          now,
        ),
      ),
    ).toMatchObject({ code: 'CASE_NOT_YOURS_TO_MOVE' });
    const onMaster = facts({ state: 'waiting', waitingOn: seat('master'), openedBy: 'owner' });
    expect(
      refused(sayMove({ ...onMaster, ownerWord: { ok: true } }, seat('room_agent'), resolve, now)),
    ).toMatchObject({ code: 'CASE_NOT_YOURS_TO_MOVE' });
  });

  // FB-1026 (ISS-1717): the standing keep-moving case waited on the owner for days and every nudge was refused
  it('the seat that opened a keep-moving case waiting on the owner takes it back, by resolving it or waiting on the master (rule: keep-moving-is-never-the-owners)', () => {
    const stuck = facts({
      state: 'waiting',
      waitingOn: seat('owner'),
      openedBy: 'room_agent',
      keepMoving: true,
    });
    expect(
      sayMove(
        stuck,
        seat('room_agent'),
        say({ as: 'room_agent', waitOn: { role: 'master' } }),
        now,
      ),
    ).toMatchObject({ move: { move: 'wait' } });
    expect(
      sayMove(
        stuck,
        seat('room_agent'),
        say({ as: 'room_agent', resolve: { outcome: 'done' } }),
        now,
      ),
    ).toMatchObject({ move: { move: 'resolve' } });
    // any other case on the owner stays his, and a follow-up time is still not the opener's
    const plain = { ...stuck, keepMoving: false };
    expect(
      refused(
        sayMove(
          plain,
          seat('room_agent'),
          say({ as: 'room_agent', waitOn: { role: 'master' } }),
          now,
        ),
      ),
    ).toMatchObject({ code: 'CASE_NOT_YOURS_TO_MOVE' });
  });

  it('the seat that opened a case waiting on the master withdraws it, and only by resolving (ISS-1587)', () => {
    const opened = facts({ state: 'waiting', waitingOn: seat('master'), openedBy: 'room_agent' });
    expect(
      sayMove(
        opened,
        seat('room_agent'),
        say({ as: 'room_agent', resolve: { outcome: 'done' } }),
        now,
      ),
    ).toMatchObject({ move: { move: 'resolve', state: 'resolved' } });
    for (const req of [
      say({ as: 'room_agent', waitOn: { role: 'master' } }),
      say({ as: 'room_agent', followUpAt: '2026-12-04T10:00:00Z' }),
    ]) {
      expect(refused(sayMove(opened, seat('room_agent'), req, now))).toMatchObject({
        code: 'CASE_NOT_YOURS_TO_MOVE',
      });
    }
    // a case that waits on a person is never withdrawn by the opener, and a seat that did not open it cannot
    const onOwner = facts({ state: 'waiting', waitingOn: seat('owner'), openedBy: 'room_agent' });
    expect(
      refused(
        sayMove(
          onOwner,
          seat('room_agent'),
          say({ as: 'room_agent', resolve: { outcome: 'x' } }),
          now,
        ),
      ),
    ).toMatchObject({ code: 'CASE_NOT_YOURS_TO_MOVE' });
    const other = facts({ state: 'waiting', waitingOn: seat('master'), openedBy: 'owner' });
    expect(
      refused(
        sayMove(
          other,
          seat('room_agent'),
          say({ as: 'room_agent', resolve: { outcome: 'x' } }),
          now,
        ),
      ),
    ).toMatchObject({ code: 'CASE_NOT_YOURS_TO_MOVE' });
  });

  it('another seat may still add to the log, and the case keeps waiting', () => {
    expect(sayMove(waiting, seat('room_agent'), say({ as: 'room_agent' }), now)).toMatchObject({
      move: { move: 'say', state: 'waiting', waitingOn: seat('master') },
    });
  });

  it('the waited-on seat answers: the case opens, or it waits on another seat, or it resolves', () => {
    expect(sayMove(waiting, seat('master'), say(), now)).toMatchObject({
      move: { move: 'say', state: 'open', waitingOn: null },
    });
    expect(
      sayMove(waiting, seat('master'), say({ waitOn: { role: 'room_agent' } }), now),
    ).toMatchObject({
      move: { state: 'waiting', waitingOn: seat('room_agent') },
    });
    expect(
      sayMove(waiting, seat('master'), say({ resolve: { outcome: 'done' } }), now),
    ).toMatchObject({
      move: { state: 'resolved' },
    });
  });
});

describe('a wait the record overtook, whoever it is on, as sidcorp-mail case c184bfdc on its asker (ISS-2432 c12, FB-1561)', () => {
  const overtaken = say({ overtaken: { evidence: 'ISS-40, ISS-49 closed' } });

  it("the case's master ends a wait on the asker or the room agent, and its follow-up clears", () => {
    for (const on of ['asker', 'room_agent', 'peer_master'] as const) {
      const waiting = facts({
        state: 'waiting',
        waitingOn: seat(on, on === 'peer_master' ? PEER : HOME),
      });
      expect(
        refused(sayMove(waiting, seat('master'), say({ resolve: { outcome: 'x' } }), now)),
      ).toMatchObject({
        code: 'CASE_NOT_YOURS_TO_MOVE',
        detail: expect.stringContaining('overtaken { evidence }'),
      });
      expect(sayMove(waiting, seat('master'), overtaken, now)).toEqual({
        move: {
          move: 'overtaken',
          state: 'open',
          waitingOn: null,
          followUpAt: null,
          outcome: null,
        },
      });
    }
  });

  it('a wait on the owner stays his, listed apart, and its follow-up clears', () => {
    const onOwner = facts({ state: 'waiting', waitingOn: seat('owner') });
    expect(sayMove(onOwner, seat('master'), overtaken, now)).toMatchObject({
      move: { move: 'overtaken', state: 'waiting', waitingOn: seat('owner'), followUpAt: null },
    });
  });

  it('only the case own master records it, only on a case that waits, and never bare', () => {
    const onAsker = facts({ state: 'waiting', waitingOn: seat('asker') });
    expect(
      refused(sayMove(onAsker, seat('room_agent'), { ...overtaken, as: 'room_agent' }, now)),
    ).toMatchObject({ code: 'CASE_NOT_YOURS_TO_MOVE' });
    expect(refused(sayMove(onAsker, seat('peer_master', PEER), overtaken, now))).toMatchObject({
      code: 'CASE_NOT_YOURS_TO_MOVE',
    });
    expect(refused(sayMove(facts(), seat('master'), overtaken, now))).toMatchObject({
      code: 'CASE_OVERTAKEN_NO_OWNER_WAIT',
    });
    expect(refused(sayMove(onAsker, seat('master'), say({ overtaken: {} }), now))).toMatchObject({
      code: 'CASE_OVERTAKEN_EVIDENCE_REQUIRED',
    });
  });
});

describe('a case on the owner seat whose log holds his answer (FB-1532)', () => {
  it("the case's own master resolves a case on the owner's seat only citing his answer in its log (FB-1532)", () => {
    const onOwner = facts({ state: 'waiting', waitingOn: seat('owner'), openedBy: 'master' });
    const resolve = say({
      as: 'master',
      resolve: { outcome: 'shipped as he chose' },
      answeredIn: 7,
    });
    const cited = { ...onOwner, answeredIn: { ok: true as const } };
    expect(sayMove(cited, seat('master'), resolve, now)).toMatchObject({
      move: { move: 'resolve' },
    });
    const bare = refused(sayMove(onOwner, seat('master'), resolve, now));
    expect(bare?.detail).toContain('answeredIn');
    const gap = {
      ...onOwner,
      answeredIn: { ok: false as const, gap: 'entry 7 was written before' },
    };
    expect(refused(sayMove(gap, seat('master'), resolve, now))?.detail).toContain(
      'entry 7 was written before',
    );
    expect(
      refused(
        sayMove(cited, seat('master'), say({ as: 'master', waitOn: { role: 'room_agent' } }), now),
      ),
    ).toMatchObject({ code: 'CASE_NOT_YOURS_TO_MOVE' });
    expect(
      refused(sayMove(cited, { role: 'peer_master', projectId: 'p-other' }, resolve, now)),
    ).toMatchObject({ code: 'CASE_NOT_YOURS_TO_MOVE' });
  });
});
