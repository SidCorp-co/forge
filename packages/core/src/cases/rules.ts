/**
 * The guards of the case conversation record (ISS-1536, REQ-110), as pure functions over what the
 * service read: who a say is made as, whether that seat is on the case and held by the caller, what
 * a resolved or waiting case lets through, and what a move must carry. Every refusal is named; the
 * service answers the first with nothing written.
 */

import {
  CASE_SPEAKING_ROLES,
  type CaseMove,
  type CaseRefusal,
  type CaseRole,
  type CaseSeat,
  type CaseState,
  type SayCaseRequest,
} from '@forge/contracts/cases';

/** A seat as the case holds it: the role and the project it acts for. */
export interface Seat {
  role: CaseRole;
  projectId: string;
}

/** What a guard reads of a case. */
export interface CaseFacts {
  projectId: string;
  state: CaseState;
  waitingOn: Seat | null;
  seats: readonly Seat[];
  /** The seat that opened the case, where its row says (ISS-1587). */
  openedBy?: Seat['role'] | undefined;
  /** The case is some project's standing keep-moving case (`support.keep_moving`, ISS-1717, FB-1026). */
  keepMoving?: boolean | undefined;
  /**
   * The owner's own message in the case's thread, as the room agent cited it (ISS-1853): `ok` where
   * support verified it was written by the owner there, else `gap` names what was missing. Never read
   * from a request body: only the support door that checked the message sets it.
   */
  ownerWord?: { ok: true } | { ok: false; gap: string } | undefined;
  answeredIn?: { ok: true } | { ok: false; gap: string } | undefined;
  overtaken?: boolean | undefined;
  raised?: { by: Seat; withdrawn: boolean } | undefined;
  orderId?: string | null | undefined;
}

const refusal = (code: CaseRefusal['code'], path: string, detail: string): CaseRefusal => ({
  code,
  path,
  detail,
});

export const sameSeat = (a: Seat, b: Seat): boolean =>
  a.role === b.role && a.projectId === b.projectId;

/**
 * Who holds a case, the seat its next look is owed to: the seat it waits on, else the project's master.
 * What wakes on a wait or a due follow-up time, and what the master's pass is told it owes.
 */
export const holderOf = (c: { projectId: string; waitingOn: Seat | null }): Seat =>
  c.waitingOn ?? { role: 'master', projectId: c.projectId };

export const seatName = (s: Seat): string => `${s.role} of project ${s.projectId}`;

/**
 * The seat a request names: a peer master acts for the project it names, which is never the case's
 * own (that is the master), and every other role acts for the case's project, so naming another
 * project for it is refused rather than read as the case's.
 */
export function seatOf(
  seat: CaseSeat,
  caseProjectId: string,
  path: string,
): { seat: Seat } | { refusal: CaseRefusal } {
  if (seat.role === 'peer_master') {
    if (!seat.projectId) {
      return {
        refusal: refusal(
          'CASE_PEER_PROJECT_INVALID',
          `${path}/projectId`,
          "a peer_master seat names the project it acts for: another project than the case's own",
        ),
      };
    }
    if (seat.projectId === caseProjectId) {
      return {
        refusal: refusal(
          'CASE_PEER_PROJECT_INVALID',
          `${path}/projectId`,
          "the case's own project's master is the master seat: a peer_master names another project",
        ),
      };
    }
    return { seat: { role: 'peer_master', projectId: seat.projectId } };
  }
  if (seat.projectId !== undefined && seat.projectId !== caseProjectId) {
    return {
      refusal: refusal(
        'CASE_PEER_PROJECT_INVALID',
        `${path}/projectId`,
        `a ${seat.role} seat acts for the case's own project ${caseProjectId}; only a peer_master names another project`,
      ),
    };
  }
  return { seat: { role: seat.role, projectId: caseProjectId } };
}

/** The asker has no voice of its own: it speaks through the room agent. */
export function cannotSayRefusal(role: CaseRole): CaseRefusal | null {
  if ((CASE_SPEAKING_ROLES as readonly string[]).includes(role)) return null;
  return refusal(
    'CASE_ROLE_CANNOT_SAY',
    '/as',
    `the ${role} speaks only through the room agent; say as ${CASE_SPEAKING_ROLES.join(', ')}`,
  );
}

export function notSeatedRefusal(facts: CaseFacts, as: Seat): CaseRefusal | null {
  if (facts.seats.some((s) => sameSeat(s, as))) return null;
  return refusal(
    'CASE_SAYER_NOT_PARTICIPANT',
    '/as',
    `${seatName(as)} is not on this case: its seats are ${facts.seats.map(seatName).join('; ')}. Join the case first, as a seat it holds`,
  );
}

export function notHeldRefusal(as: Seat, held: boolean, permission: string): CaseRefusal | null {
  if (held) return null;
  const set = as.role === 'approver' ? ' and a place in the order machine’s approver set' : '';
  return refusal(
    'CASE_ROLE_NOT_HELD',
    '/as',
    `saying as ${seatName(as)} needs ${permission} on project ${as.projectId}${set}, which this caller does not hold`,
  );
}

export function approverOrderRefusal(
  seats: readonly Seat[],
  orderId: string | null,
  path: string,
): CaseRefusal | null {
  if (orderId !== null || !seats.some((s) => s.role === 'approver')) return null;
  return refusal(
    'CASE_APPROVER_ORDER_REQUIRED',
    path,
    'an approver seat is the approver of one waiting server order: name it in `order` (the command id from servers commands); nothing was written',
  );
}

export const orderNotWaitingRefusal = (orderId: string): CaseRefusal =>
  refusal(
    'CASE_APPROVER_ORDER_NOT_WAITING',
    '/order',
    `server order ${orderId} is not this project's order waiting for approval: an approver case is opened only on an order still at waiting_approval; nothing was written`,
  );

export function resolvedRefusal(facts: CaseFacts): CaseRefusal | null {
  if (facts.state !== 'resolved') return null;
  return refusal(
    'CASE_RESOLVED',
    '',
    'this case is resolved: it takes no say, no wait and no new seat. Open a new case for a new need',
  );
}

/** What the case becomes when a say lands. */
export interface Move {
  move: CaseMove;
  state: CaseState;
  waitingOn: Seat | null;
  /** The new follow-up time, `null` to clear it, `undefined` to keep it. */
  followUpAt: Date | null | undefined;
  outcome: string | null;
}

function notYoursWay(facts: CaseFacts, waitingOn: Seat, as: Seat): string {
  const master = as.role === 'master' && as.projectId === facts.projectId;
  if (waitingOn.role !== 'owner')
    return master
      ? '. Where the record shows this wait overtaken (its issues closed, a key rotated, the question answered elsewhere), close it with overtaken { evidence } naming those records: the wait ends and its follow-up clears'
      : '';
  if (as.role === 'room_agent')
    return `. Where he already answered in this case's thread, cite his own message: ${facts.ownerWord && !facts.ownerWord.ok ? `${facts.ownerWord.gap}` : 'no owner message was cited; pass ownerMessage with its id, and waitOn another seat or resolve'}`;
  if (as.role === 'master' && as.projectId === facts.projectId)
    return `. Where his answer is already in this case's log, resolve citing that entry's seq in answeredIn${facts.answeredIn && !facts.answeredIn.ok ? `: ${facts.answeredIn.gap}` : ''}; where later events overtook his wait, record it with overtaken { evidence }`;
  return '';
}

function onOvertakenOrTakeUp(
  facts: CaseFacts,
  as: Seat,
  req: SayCaseRequest,
): { move: Move } | { refusal: CaseRefusal } {
  const field = req.overtaken ? '/overtaken' : '/takeUp';
  if (req.waitOn || req.resolve || req.followUpAt || (req.overtaken && req.takeUp)) {
    return {
      refusal: refusal(
        'CASE_MOVE_CONFLICT',
        field,
        `${field.slice(1)} stands alone: leave waitOn, resolve, followUpAt and the other of overtaken and takeUp out`,
      ),
    };
  }
  const master = as.role === 'master' && as.projectId === facts.projectId;
  if (req.overtaken ? !master : as.role !== 'owner') {
    return {
      refusal: refusal(
        'CASE_NOT_YOURS_TO_MOVE',
        field,
        req.overtaken
          ? "only the master of the case's project records a wait as overtaken"
          : 'only the owner takes his wait up again',
      ),
    };
  }
  if (req.overtaken ? !facts.waitingOn : facts.waitingOn?.role !== 'owner') {
    return {
      refusal: req.overtaken
        ? refusal('CASE_OVERTAKEN_NO_OWNER_WAIT', field, 'the case waits on no seat')
        : refusal('CASE_NOTHING_TO_TAKE_UP', field, 'the case waits on no owner'),
    };
  }
  if (req.takeUp && !facts.overtaken) {
    return {
      refusal: refusal(
        'CASE_NOTHING_TO_TAKE_UP',
        field,
        'his wait is not recorded as overtaken: it is still listed',
      ),
    };
  }
  if (req.overtaken && !req.overtaken.evidence) {
    return {
      refusal: refusal(
        'CASE_OVERTAKEN_EVIDENCE_REQUIRED',
        '/overtaken/evidence',
        'recording a wait as overtaken names what shows it: an issue key, a release, a sha or an entry of this log',
      ),
    };
  }
  const endsWaitNotOnOwner = req.overtaken && facts.waitingOn?.role !== 'owner';
  return {
    move: {
      move: req.overtaken ? 'overtaken' : 'say',
      state: endsWaitNotOnOwner ? 'open' : facts.state,
      waitingOn: endsWaitNotOnOwner ? null : facts.waitingOn,
      followUpAt: req.overtaken ? null : undefined,
      outcome: null,
    },
  };
}

function onWithdraw(
  facts: CaseFacts,
  as: Seat,
  req: SayCaseRequest,
): { move: Move } | { refusal: CaseRefusal } {
  const beside = [
    'waitOn',
    'resolve',
    'followUpAt',
    'options',
    'recommendation',
    'answeredIn',
    'overtaken',
    'takeUp',
  ] as const;
  const with_ = beside.find((f) => req[f] !== undefined);
  if (with_) {
    return {
      refusal: refusal(
        'CASE_MOVE_CONFLICT',
        `/${with_}`,
        `withdraw stands alone: leave ${with_} out, and say the next move in a later message`,
      ),
    };
  }
  if (!req.withdraw?.reason) {
    return {
      refusal: refusal(
        'CASE_WITHDRAW_REASON_REQUIRED',
        '/withdraw/reason',
        'withdrawing a wait says why it no longer holds: withdraw { reason, evidence }',
      ),
    };
  }
  if (!req.withdraw.evidence) {
    return {
      refusal: refusal(
        'CASE_WITHDRAW_EVIDENCE_REQUIRED',
        '/withdraw/evidence',
        'withdrawing a wait names what shows it: a message id, a link or a record id, as withdraw { reason, evidence }',
      ),
    };
  }
  if (!facts.waitingOn || facts.raised?.withdrawn) {
    return {
      refusal: refusal(
        'CASE_WITHDRAW_NO_WAIT',
        '/withdraw',
        facts.raised?.withdrawn
          ? 'the last wait of this case is already withdrawn: there is no wait to take back'
          : 'this case waits on no seat: the wait was answered or moved on, so there is nothing to take back',
      ),
    };
  }
  if (!facts.raised)
    throw new Error('cases: a waiting case has no wait in its log, so nobody raised it');
  if (!sameSeat(facts.raised.by, as)) {
    return {
      refusal: refusal(
        'CASE_WITHDRAW_NOT_RAISER',
        '/withdraw',
        `the current wait was raised by the ${seatName(facts.raised.by)}: only that seat withdraws it. ${seatName(as)} can say without it to add to the log`,
      ),
    };
  }
  const back = as.role === 'owner' ? null : as;
  return {
    move: {
      move: 'withdrawn',
      state: back ? 'waiting' : 'open',
      waitingOn: back,
      followUpAt: null,
      outcome: null,
    },
  };
}

/**
 * The guards of a say on a case that is not resolved, then the move it makes. While the case waits
 * on a seat, only that seat's say moves it; any other seat's say is appended and moves nothing.
 */
export function sayMove(
  facts: CaseFacts,
  as: Seat,
  req: SayCaseRequest,
  now: Date,
): { move: Move } | { refusal: CaseRefusal } {
  if (req.withdraw) return onWithdraw(facts, as, req);
  if (req.overtaken || req.takeUp) return onOvertakenOrTakeUp(facts, as, req);
  if (req.waitOn && req.resolve) {
    return {
      refusal: refusal(
        'CASE_MOVE_CONFLICT',
        '/resolve',
        'a message either waits on a seat or resolves the case, not both',
      ),
    };
  }
  if (req.resolve && req.followUpAt) {
    return {
      refusal: refusal(
        'CASE_MOVE_CONFLICT',
        '/followUpAt',
        'a resolved case has no follow-up time: leave followUpAt out when resolving',
      ),
    };
  }
  const moves = Boolean(req.waitOn || req.resolve || req.followUpAt);
  // the seat that opened a case waiting on the project's driver withdraws it by resolving it with its
  // outcome (ISS-1587, FB-930): a nudge outlives the work it was said for, and nothing else of it moves.
  // A case waiting on a person is never withdrawn so: his answer is his.
  const withdraws =
    facts.waitingOn?.role === 'master' &&
    Boolean(req.resolve) &&
    !req.waitOn &&
    !req.followUpAt &&
    facts.openedBy === as.role;
  // a standing keep-moving case is the room's own nudge to the driver, never a decision of the owner's
  // (FB-1026): where it came to wait on him, the seat that opened it takes it back, by resolving it or
  // by waiting on the master again, so the nudge is not refused for days
  const takesBack =
    facts.keepMoving === true &&
    facts.waitingOn?.role === 'owner' &&
    facts.openedBy === as.role &&
    !req.followUpAt &&
    (Boolean(req.resolve) || req.waitOn?.role === 'master');
  // the owner already answered in the case's thread (ISS-1853): the room agent hands the case on, or
  // resolves it, citing his own message, which support verified; his seat is left by his word, not by the agent's
  const ownersWord =
    facts.waitingOn?.role === 'owner' &&
    as.role === 'room_agent' &&
    facts.ownerWord?.ok === true &&
    !req.followUpAt &&
    (Boolean(req.resolve) || (req.waitOn !== undefined && req.waitOn.role !== 'owner'));
  const answeredInLog =
    facts.waitingOn?.role === 'owner' &&
    as.role === 'master' &&
    as.projectId === facts.projectId &&
    facts.answeredIn?.ok === true &&
    Boolean(req.resolve) &&
    !req.waitOn &&
    !req.followUpAt;
  if (
    facts.waitingOn &&
    moves &&
    !withdraws &&
    !takesBack &&
    !ownersWord &&
    !answeredInLog &&
    !sameSeat(facts.waitingOn, as)
  ) {
    const own = facts.raised && !facts.raised.withdrawn && sameSeat(facts.raised.by, as);
    const missing = `${notYoursWay(facts, facts.waitingOn, as)}${own ? '. You raised this wait: where it no longer holds, take it back with withdraw { reason, evidence }' : ''}`;
    return {
      refusal: refusal(
        'CASE_NOT_YOURS_TO_MOVE',
        req.waitOn ? '/waitOn' : req.resolve ? '/resolve' : '/followUpAt',
        `this case waits on the ${seatName(facts.waitingOn)}: only that seat's say moves it. Say without waitOn, resolve or followUpAt to add to the log${missing}`,
      ),
    };
  }
  if (req.followUpAt && new Date(req.followUpAt).getTime() <= now.getTime()) {
    return {
      refusal: refusal(
        'CASE_FOLLOW_UP_PAST',
        '/followUpAt',
        `followUpAt ${req.followUpAt} is not in the future: name the moment whoever holds the case looks again`,
      ),
    };
  }
  if (req.resolve) {
    if (!req.resolve.outcome) {
      return {
        refusal: refusal(
          'CASE_OUTCOME_REQUIRED',
          '/resolve/outcome',
          'resolving names its outcome: what the case came to, in a sentence the room agent can give the person',
        ),
      };
    }
    return {
      move: {
        move: 'resolve',
        state: 'resolved',
        waitingOn: null,
        followUpAt: null,
        outcome: req.resolve.outcome,
      },
    };
  }
  if (req.waitOn) {
    const target = seatOf(req.waitOn, facts.projectId, '/waitOn');
    if ('refusal' in target) return target;
    if (sameSeat(target.seat, as)) {
      return {
        refusal: refusal('CASE_WAIT_TARGET_INVALID', '/waitOn', 'a seat cannot wait on itself'),
      };
    }
    if (!facts.seats.some((s) => sameSeat(s, target.seat))) {
      return {
        refusal: refusal(
          'CASE_WAIT_TARGET_INVALID',
          '/waitOn',
          `${seatName(target.seat)} is not on this case: add it first (POST participants), then wait on it`,
        ),
      };
    }
    const decides = target.seat.role === 'owner' || target.seat.role === 'admin_agent';
    if (decides && (!req.options || !req.recommendation)) {
      return {
        refusal: refusal(
          'CASE_ESCALATION_NEEDS_OPTIONS',
          req.options ? '/recommendation' : '/options',
          `waiting on the ${target.seat.role} carries options (at least two, each a label) and a recommendation: they decide from them`,
        ),
      };
    }
    return {
      move: {
        move: 'wait',
        state: 'waiting',
        waitingOn: target.seat,
        followUpAt: req.followUpAt ? new Date(req.followUpAt) : undefined,
        outcome: null,
      },
    };
  }
  const answered = facts.waitingOn !== null && sameSeat(facts.waitingOn, as);
  return {
    move: {
      move: 'say',
      state: answered ? 'open' : facts.state,
      waitingOn: answered ? null : facts.waitingOn,
      followUpAt: req.followUpAt ? new Date(req.followUpAt) : undefined,
      outcome: null,
    },
  };
}

/** A new seat: not already on the case. */
export function seatTakenRefusal(facts: CaseFacts, seat: Seat): CaseRefusal | null {
  if (!facts.seats.some((s) => sameSeat(s, seat))) return null;
  return refusal('CASE_SEAT_TAKEN', '/seat', `${seatName(seat)} is already on this case`);
}
