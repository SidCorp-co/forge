// ISS-2111 c17: a product question is refused by name where it is not in the language of the room it is
// put to. forge's document declares no content language while its decision thread is Vietnamese, so a
// check that read the project's setting alone let an English question through at dev.1157.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const world = vi.hoisted(() => ({
  room: null as { language: 'vi' | 'en'; room: string } | null,
  setting: { source: 'default', contentLanguage: 'en' } as { source: string; contentLanguage: string },
}));

vi.mock('./ports.js', () => ({ deciderRoomLanguage: async () => world.room }));
vi.mock('../project-config/index.js', () => ({ readContentLanguage: async () => world.setting }));

const { refuseProductLanguage } = await import('./product-shape.js');

const ENGLISH = 'Should the export carry the draft rows?';
const VIETNAMESE = 'Bản xuất có kèm dòng nháp không?'; // i18n-allow: the Vietnamese question under test

const refusal = (prompt: string) =>
  refuseProductLanguage('p-1', prompt).then(
    () => null,
    (err: { refusals: { code: string; detail: string }[] }) => ({
      code: err.refusals[0]?.code,
      message: err.refusals[0]?.detail,
    }),
  );

beforeEach(() => {
  world.room = null;
  world.setting = { source: 'default', contentLanguage: 'en' };
});

describe("a product question in the room's language", () => {
  it('refuses an English question to a Vietnamese room by name, though the project declares no language', async () => {
    world.room = { language: 'vi', room: 'FORGE' };
    const err = await refusal(ENGLISH);
    expect(err?.code).toBe('QUESTION_LANGUAGE_NOT_ROOMS');
    expect(err?.message).toContain('room FORGE');
    expect(await refusal(VIETNAMESE)).toBeNull();
  });

  it("reads the room before the project's setting: an English room takes an English question", async () => {
    world.room = { language: 'en', room: 'OPS' };
    world.setting = { source: 'document', contentLanguage: 'vi' };
    expect(await refusal(ENGLISH)).toBeNull();
  });

  it("falls back to the project's declared language where the room says none (a direct message)", async () => {
    world.setting = { source: 'document', contentLanguage: 'vi' };
    expect((await refusal(ENGLISH))?.code).toBe('QUESTION_LANGUAGE_NOT_ROOMS');
    world.setting = { source: 'default', contentLanguage: 'en' };
    expect(await refusal(ENGLISH)).toBeNull();
  });

  it('lets a prompt too short to read pass', async () => {
    world.room = { language: 'vi', room: 'FORGE' };
    expect(await refusal('OK?')).toBeNull();
  });
});
