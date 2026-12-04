import { describe, expect, it } from 'vitest';
import { interimPostIn } from './interim-post.js';
import { shippedRoomGuideBody } from './room-guide.js';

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
});
