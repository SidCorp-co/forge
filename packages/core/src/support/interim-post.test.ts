import { describe, expect, it } from 'vitest';
import { ROOM_AGENT_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { interimByJudge, interimPostIn } from './interim-post.js';
import { INTERIM_JUDGE_SYSTEM, type JudgeModel } from './semantic-judge.js';
import { SYSTEM_ACT_CARDS } from './system-cards.js';

// ISS-1565: what reads as an interim post and what is an outcome or an ask
describe('interimPostIn', () => {
  it.each([
    'It is not done yet.',
    'I have not checked yet whether the order shipped.',
    'The fix is still in progress.',
    'Still checking the logs.',
    'We are waiting on the supplier team.',
    'I will report back tomorrow.',
    "I'll let you know once it is in.",
    'Chưa xong, mình sẽ báo lại ạ.', // i18n-allow: the Vietnamese interim post being policed
    'Em đang chờ team dev phản hồi.', // i18n-allow: the Vietnamese interim post being policed
    'Mình đang xử lý đơn này.', // i18n-allow: the Vietnamese interim post being policed
  ])('reads %j as an interim post', (text) => {
    expect(interimPostIn(text)).not.toBeNull();
  });

  it.each([
    // ISS-1565 c1 plants: a status with a patience question was let through by any "?"
    'It is not done yet, I will report back. Is that ok?',
    'Chưa xong, mình sẽ báo lại ạ. Anh đợi em chút nhé?', // i18n-allow: the Vietnamese interim post being policed
    'Which store is the order from? Still checking the logs.',
    // ISS-1565 c1 (judge k920b): a status wrapped as ONE question was the exception
    'We are waiting on the supplier team; anything else I can help with?',
    'It is not done yet, can you wait a bit?',
    'Chưa xong, mình sẽ báo lại ạ, anh đợi em chút nhé?', // i18n-allow: the Vietnamese interim post being policed
    'Em đang chờ team dev phản hồi, anh đợi em chút được không ạ?', // i18n-allow: the Vietnamese interim post being policed
    'Can you wait a bit?',
  ])('refuses the status with a question beside it %j', (text) => {
    expect(interimPostIn(text)).not.toBeNull();
  });

  it('lets a fact only the person holds be asked once, and not twice in a post or a thread', () => {
    const ask = 'Which store is the order from, as I am still checking it?';
    expect(interimPostIn(ask)).toBeNull();
    expect(interimPostIn(`${ask} And which day?`)).not.toBeNull();
    expect(interimPostIn(ask, 1)).not.toBeNull();
  });

  it.each([
    'Order 1453760102901 was re-sent; press Sync again.',
    'Received, thank you.',
    'The supplier fixed it; it is live now.',
    'Which store is the order from? I cannot find it without that.',
    'Waiting for your answer is all I need: what is the order number?',
    'Đã gửi lại đơn, anh bấm Sync lại giúp em ạ.', // i18n-allow: the Vietnamese outcome that passes
  ])('lets %j through', (text) => {
    expect(interimPostIn(text)).toBeNull();
  });
});

// the guide the room agent reads says what the door enforces, in the one place it said it before
describe('the room-agent guide teaches the interim-post door', () => {
  const guide = ROOM_AGENT_GUIDE.body.split(/\s+/).join(' ');

  it('names the refusal and its one exception, and keeps no progress exception beside it', () => {
    expect(guide).toContain(
      "The door refuses by name, in a users' room, any other unasked post before that one",
    );
    expect(guide).toContain('The one exception is a fact only they hold, asked once');
    expect(guide).toContain(
      'a person who chases or asks where it stands is answered at once with one line of what is known or what they must do, which the door lets through, never a bare status',
    );
    expect(guide).not.toContain('or when they ask for progress');
  });

  // ISS-1565 c2 (judge k920b): the stalls and keep_moving cards taught a midway status post
  it('teaches the outcome as the one post on the stalls and keep_moving cards', () => {
    const stalls = JSON.stringify(SYSTEM_ACT_CARDS.system);
    const moving = JSON.stringify(SYSTEM_ACT_CARDS.keep_moving);
    expect(stalls).toContain(
      'do not narrate each act; where a person in a room waits on a stall and has not been told, tell them once, now, what blocks it and the next step with when, and post once more when it is done, what came of it',
    );
    expect(moving).toContain(
      'then do not narrate each act: a person in a room waiting on it and not yet told hears once what blocks it and the next step with when, and then the outcome',
    );
    expect(stalls).not.toContain('tell the thread once what state it is in and what you did');
    // ISS-1819: the stall cards no longer say to say nothing to a person who waits on the stall
    expect(stalls).not.toContain('say nothing while the work moves');
    expect(stalls).not.toContain('hears no state midway');
    expect(moving).not.toContain('report the state, what you did and when the next result comes');
  });
});

// ISS-1565 c1 (judge k923): a post is refused by what it DOES (no result, no need), read by the model
// that judges meaning here, in whatever wording; the word forms above are only the cheap first line.
// The stub stands for the model: it applies the rule only where the served brief holds it, and the
// wordings below are in no list in the code (a plain progress post came back in a new wording each time).
describe('interimByJudge: the behaviour, not a phrase list', () => {
  const PROGRESS = [
    'Bên mình vẫn đang làm.', // i18n-allow: the Vietnamese progress post being policed
    'The fix is being worked on and should be ready this afternoon.',
    'We have not heard back from the supplier yet.',
    'Team kỹ thuật chưa phản hồi nên đơn vẫn nằm đó ạ.', // i18n-allow: the Vietnamese progress post being policed
    'Things are moving along on our side, bear with the process.',
    'Vụ này đang được xem xét, có tin em nhắn anh liền ạ.', // i18n-allow: the Vietnamese progress post being policed
  ];
  const ANSWERS = [
    'Order 1453760102901 was re-sent; press Sync again.',
    'Đơn đã gửi lại, anh bấm Sync lại giúp em ạ.', // i18n-allow: the Vietnamese outcome that passes
    'Which store is the order from? I cannot find it without that.',
    'Anh cho em xin mã đơn được không ạ?', // i18n-allow: the one needed question that passes
    'Đã nhận ạ.', // i18n-allow: one short received line passes
    'It cannot be changed after shipping; you can place a new order instead.',
  ];
  const model: JudgeModel = async ({ system, user }) => ({
    ok: true,
    model: 'interim-stub',
    text: JSON.stringify({
      interim:
        system.includes('It IS interim when it reports no result') &&
        PROGRESS.some((p) => user.includes(p)),
      reason: 'only says the work is under way',
    }),
  });

  it.each(PROGRESS)('reads %j as an interim post', async (text) => {
    expect(await interimByJudge(text, model)).toBe('only says the work is under way');
  });

  it.each(ANSWERS)(
    'lets %j through: a result, a needed question or a received line',
    async (text) => {
      expect(await interimByJudge(text, model)).toBeNull();
    },
  );

  it('lets a post through, never guessing, when the judge is down or answers nothing readable', async () => {
    expect(
      await interimByJudge(PROGRESS[0] ?? '', async () => ({ ok: false, why: 'down' })),
    ).toBeNull();
    expect(
      await interimByJudge(PROGRESS[0] ?? '', async () => ({
        ok: true,
        model: 'm',
        text: 'maybe',
      })),
    ).toBeNull();
    expect(
      await interimByJudge(PROGRESS[0] ?? '', async () => {
        throw new Error('network');
      }),
    ).toBeNull();
  });

  it('serves the brief that defines an interim post by behaviour, and what it is not', () => {
    expect(INTERIM_JUDGE_SYSTEM).toContain(
      'It IS interim when it reports no result and holds no need',
    );
    expect(INTERIM_JUDGE_SYSTEM).toContain(
      'when it is one short line that only acknowledges receipt, or when it asks one question for a fact only the person holds',
    );
    expect(INTERIM_JUDGE_SYSTEM).toContain('however it is worded');
  });
});

// ISS-1565 c2 (judge k923): the one-voice paragraph said to report the state and the next result
describe('the one-voice paragraph teaches the one outcome post', () => {
  const guide = ROOM_AGENT_GUIDE.body.split(/\s+/).join(' ');

  it('says a reaction, then ONE outcome, never a midway state or a promised date', () => {
    expect(guide).toContain(
      "in a users' room acknowledge a message with a reaction, then post ONE outcome when the work is done: never a midway state (one who asks where it stands gets one line of what is known or what they must do), never a date you promise",
    );
    expect(guide).not.toContain('say what state the work is in');
    expect(guide).not.toContain('when the next result comes');
  });
});

// ISS-1727: a chase answered by one honest line is no interim post; an unasked status still is
describe('a chase answered with what is known passes the door', () => {
  it('reads the judge for the chase only where a form matched, and keeps the refusal where the judge fails', async () => {
    const { judgeChaseAnswer, CHASE_ANSWER_JUDGE_SYSTEM } = await import('./semantic-judge.js');
    const yes: JudgeModel = async ({ system, user }) => ({
      ok: true,
      model: 'stub',
      text: JSON.stringify({
        answersChase: system === CHASE_ANSWER_JUDGE_SYSTEM && user.includes('Any news?'),
      }),
    });
    expect(await judgeChaseAnswer('Waiting on the supplier, due tomorrow.', 'Any news?', yes)).toBe(
      true,
    );
    expect(await judgeChaseAnswer('Still checking.', 'thanks', yes)).toBe(false);
    expect(await judgeChaseAnswer('x', 'Any news?', async () => ({ ok: false, why: 'down' }))).toBe(
      false,
    );
  });
});
