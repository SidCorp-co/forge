// A product question is put to a person in a room (ISS-2111 c17): it asks, it offers options, and it is in the room's language.

import type { QuestionRefusalCode } from '@forge/contracts/questions';
import { refuser } from '../lib/refusal.js';
import { readContentLanguage } from '../project-config/index.js';
import { deciderRoomLanguage } from './ports.js';
import type { AskAnswer } from './write.js';

const refuseQuestion = refuser<QuestionRefusalCode>('QUESTION_REFUSED');

const VIETNAMESE_LETTER = /[ăâđêôơưàáạảãằắặẳẵầấậẩẫèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]/iu; // i18n-allow: the letters that mark Vietnamese
const WORD = /\p{L}{2,}/gu;

export function readsVietnamese(text: string): boolean {
  return VIETNAMESE_LETTER.test(text.normalize('NFC'));
}

export function refuseProductShape(prompt: string, answer: AskAnswer): void {
  if (!/[?？]/.test(prompt)) {
    throw refuseQuestion(
      'QUESTION_PRODUCT_NOT_A_QUESTION',
      `a product question asks the decider something, and this prompt asks nothing: "${prompt.slice(0, 80)}" holds no question mark. A report or a statement goes in a post or a comment; a product question is one question ending in "?", with its options`,
      '/prompt',
    );
  }
  if (answer.shape !== 'choice') {
    throw refuseQuestion(
      'QUESTION_PRODUCT_NOT_A_QUESTION',
      'a product question offers the decider options to choose from, and this one is a free-text round: send `options` (one per choice, with its cost) and `recommendedOptionId`',
      '/options',
    );
  }
}

/** The language of the room the question is put to: what its people write, else the project's declared content language. */
async function askedRoomLanguage(projectId: string): Promise<{ vi: boolean; from: string } | null> {
  const room = await deciderRoomLanguage(projectId);
  if (room) return { vi: room.language === 'vi', from: `its people write in it, room ${room.room}` };
  const setting = await readContentLanguage(projectId);
  if (setting.source !== 'document') return null;
  return {
    vi: setting.contentLanguage.toLowerCase().startsWith('vi'),
    from: `the project's contentLanguage "${setting.contentLanguage}"`,
  };
}

export async function refuseProductLanguage(projectId: string, prompt: string): Promise<void> {
  const room = await askedRoomLanguage(projectId);
  if (!room?.vi) return;
  const words = prompt.match(WORD)?.length ?? 0;
  if (words < 3 || readsVietnamese(prompt)) return;
  throw refuseQuestion(
    'QUESTION_LANGUAGE_NOT_ROOMS',
    `this product question is put to the decider in a room whose language is Vietnamese (${room.from}), and its prompt is written in another language: write the prompt and each option in Vietnamese, then ask again`,
    '/prompt',
  );
}
