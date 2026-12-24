// The product questions still waiting on a person in a thread, as the receiver's turn lists them
// (ISS-2112): one post may answer several, so the turn names each with its id, its words and its
// options, and the receiver records every one it answers through the tree's `answer` door.

import { isChoiceStep } from '../db/schema-questions.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import { openQuestionsOfThread } from '../questions/index.js';

const SHOWN = 12;
const WORDS = 400;

const clipped = (text: string) =>
  text.length > WORDS ? `${text.slice(0, WORDS - 1).trimEnd()}…` : text;

/** The section naming a thread's open product questions, or null where it holds none. */
export async function deciderOpenNote(rid: string, thread: string): Promise<string | null> {
  const open = await openQuestionsOfThread(rid, thread);
  if (open.length === 0) return null;
  const lines = open.slice(0, SHOWN).map((q) => {
    const step = q.steps.at(-1);
    if (!step) return `- question ${q.id}`;
    const words = step.sensitive
      ? 'its words are withheld (sensitive): the person reads it in Forge'
      : `${clipped(step.prompt)}${
          isChoiceStep(step)
            ? `\noptions: ${step.options.map((o) => `${o.id} (${o.label})`).join(', ')}`
            : ''
        }`;
    return `- question ${q.id}:\n${markUntrusted(words, { source: 'the question as its writer put it' })}`;
  });
  const more = open.length > SHOWN ? [`- and ${open.length - SHOWN} more`] : [];
  return [
    `Product questions waiting on a person in this thread (${open.length}):`,
    ...lines,
    ...more,
    'A message may answer none, some or all of them. Record each it answers with support.tree { thread, door: "answer", payload: { question, message, option? } }; the rest stay open, and you name which in your reply.',
  ].join('\n');
}
