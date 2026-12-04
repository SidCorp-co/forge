import { describe, expect, it } from 'vitest';
import { interimPostIn } from './interim-post.js';
import { shippedRoomGuideBody } from './room-guide.js';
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
  const guide = shippedRoomGuideBody().split(/\s+/).join(' ');

  it('names the refusal and its one exception, and keeps no progress exception beside it', () => {
    expect(guide).toContain(
      "The door refuses by name, in a users' room, any other post before that one",
    );
    expect(guide).toContain('The one exception is a fact only they hold, asked once');
    expect(guide).not.toContain('or when they ask for progress');
  });

  // ISS-1565 c2 (judge k920b): the stalls and keep_moving cards taught a midway status post
  it('teaches the outcome as the one post on the stalls and keep_moving cards', () => {
    const stalls = JSON.stringify(SYSTEM_ACT_CARDS.system);
    const moving = JSON.stringify(SYSTEM_ACT_CARDS.keep_moving);
    expect(stalls).toContain(
      'then post once, when it is done, what came of it: a person in a users’ room hears no state midway, only a reaction or one received line',
    );
    expect(moving).toContain(
      'then say nothing midway: the outcome is the one post, and the person has a reaction or one received line until it',
    );
    expect(stalls).not.toContain('tell the thread once what state it is in and what you did');
    expect(moving).not.toContain('report the state, what you did and when the next result comes');
  });
});
