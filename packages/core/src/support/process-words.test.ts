// @direct-test-of packages/core/src/support/process-words.ts
// @direct-test-of packages/core/src/support/reply-patterns.ts
// ISS-1561 6a: the words of our process are refused by name in a users' room and counted by the daily
// rule from the same pattern. The two replies are synthetic, in the wording the Suport-HRM replies took.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

const world = vi.hoisted(() => ({ readers: 'users', recorded: [] as unknown[] }));
vi.mock('./grants.js', () => ({ readersOf: async () => world.readers }));
vi.mock('./store.js', () => ({
  insertAction: async (row: unknown) => {
    world.recorded.push(row);
    return row;
  },
}));

const { processWordIn, processWordRefusal } = await import('./process-words.js');
const { LEDGER_PATTERN } = await import('./reply-patterns.js');

const PLANTED = [
  'Em đã hỏi master, bản ghi cho thấy phiên chạy đã landing nhánh fix/hrm-12 và commit đã lên.', // i18n-allow: a synthetic reply in the words being policed
  'Sổ phát hành ghi nhận verdict đạt, em sẽ báo lại anh nhé.', // i18n-allow: a synthetic reply in the words being policed
];

describe('the words of our process in a users’ room (ISS-1561)', () => {
  it.each(PLANTED)('names a process word in %j', (text) => {
    expect(
      processWordIn(text),
      'PROCESS_WORD: the reply holds a word of our process',
    ).not.toBeNull();
  });

  it.each([
    'Dự án đang đặt chỉ xây một việc một lúc, anh chọn giúp em.', // i18n-allow: the SidCRM reply, planted (ISS-1709)
    'Giới hạn builder hiện là 1, anh muốn nâng lên không?', // i18n-allow: the SidCRM reply, planted (ISS-1709)
    'The builder limit is one at a time.',
  ])('names the delivery setting in %j (ISS-1709)', (text) => {
    expect(processWordIn(text)).not.toBeNull();
  });

  it.each(PLANTED)('is counted by the daily rule from the same words: %j', (text) => {
    expect(new RegExp(LEDGER_PATTERN, 'i').test(text)).toBe(true);
  });

  it.each([
    'Tab Master CRM đã có dữ liệu mới, anh mở lại giúp em ạ.', // i18n-allow: a plain reply that passes
    'Chi nhánh Hà Nội đã nhận đơn, anh kiểm tra lại giúp em.', // i18n-allow: a plain reply that passes
    'Đã sửa xong lỗi, anh bấm Đồng bộ lại là thấy.', // i18n-allow: a plain reply that passes
  ])('lets %j through', (text) => {
    expect(processWordIn(text)).toBeNull();
  });
});

describe('ISS-1717 c11 (ruling 3): no capacity or configuration talk in a client room', () => {
  const room = { id: 'r-1', projectId: 'p-1' } as unknown as RoomRow;
  const refuse = (text: string, tool = 'reply') => processWordRefusal(room, null, 'T1', text, tool);
  beforeEach(() => {
    world.readers = 'users';
    world.recorded = [];
  });

  it.each([
    'The AI quota for this project is used up.',
    'We hit the rate limit, so it waits.',
    'The room configuration only lets one ask a minute.',
    'Em đã đổi cấu hình nhóm này rồi ạ.', // i18n-allow: a synthetic reply in the words being policed
    'Giới hạn tin nhắn của phòng là 30 mỗi phút.', // i18n-allow: a synthetic reply in the words being policed
  ])('refuses %j by name with the passing form, recording it and posting nothing', async (text) => {
    const out = await refuse(text);
    expect(out?.ok).toBe(false);
    const said = JSON.stringify(out);
    expect(said).toContain('SUPPORT_PROCESS_WORD');
    expect(said).toContain("capacity or the room's configuration");
    expect(said).toContain('technical thread');
    expect(world.recorded).toHaveLength(1);
  });

  it('lets the same words through in a team room and on another tool', async () => {
    expect(await refuse('The rate limit is 30 a minute.', 'note')).toBeNull();
    world.readers = 'team';
    expect(await refuse('The rate limit is 30 a minute.')).toBeNull();
    expect(world.recorded).toEqual([]);
  });

  it('lets a product setting through', async () => {
    expect(await refuse('Cấu hình sản phẩm đã lưu, anh tải lại trang nhé.')).toBeNull(); // i18n-allow: a plain reply that passes
    expect(await refuse('Your notification settings are saved.')).toBeNull();
  });
});
