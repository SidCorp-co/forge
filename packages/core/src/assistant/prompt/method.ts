// How a request gets worked, the same at every door: the guide `answering-as-the-assistant`, read from
// the project's teaching texts, so the prompt and the guide are one text and a correction to it is a
// knowledge write (REQ-140 BC-1). What is true of one channel belongs in that channel's door layer.

import { guideTeachingSlug, taughtText } from '../../knowledge/index.js';
import type { PromptLayer } from './layer.js';

export const METHOD_LAYER: PromptLayer = { id: 'method', text: '{method}' };

export const assistantMethod = async (projectId?: string): Promise<string> =>
  (await taughtText(guideTeachingSlug('answering-as-the-assistant'), projectId)).body;
