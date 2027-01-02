import { OWNER_ASK_LIST } from '../guides/index.js';
import { DATE_ONLY_WORDS } from '../issues/index.js';
import { agrees } from '../lib/plural.js';
import type { PersonQuestionOwed, StaleWorkOwed, UnaskedWaitOwed } from './ports.js';

/** Unblocked work idle 12 hours: core moves none of it, it names each issue and the master decides (REQ-130 BC-2). */
export function staleWorkLine(stale: readonly StaleWorkOwed[] | undefined): string {
  if (!stale || stale.length === 0) return '';
  const held = stale.filter((s) => s.heldUntil);
  const parked = stale.filter((s) => !s.heldUntil && s.parkUnasked);
  const work = stale.filter((s) => !s.heldUntil && !s.parkUnasked);
  const at = (s: StaleWorkOwed) => `${s.key} ${s.hours} h at \`${s.status}\``;
  const workLine =
    work.length === 0
      ? ''
      : ` ${work.length} unblocked issue${agrees(work.length, ' has', 's have')} sat 12 hours or more with no move and no run (${work.map((s) => `${at(s)}, held by ${s.holder}`).join('; ')}): none is blocked and no person owes an answer on it, so each is yours to move now. Take it, or hand it back for the next dispatch, or hold it at \`on_hold\` with the reason and what ends the hold, or, where it waits on a person or a date, record that as a decision naming who and until when (\`reason\` and \`until\`). A comment does not restart the clock; a move or a run does. At 24 hours the owner is told, one line per issue that is still silent.`;
  const heldLine =
    held.length === 0
      ? ''
      : ` ${held.length} issue${agrees(held.length, ' is', 's are')} held by a dated decision that does not say whom ${agrees(held.length, 'it waits', 'they wait')} on (${held.map((s) => `${at(s)} until ${s.heldUntil}`).join('; ')}): where it waits on a person, record the decision again naming them (\`waits on <who>\`) with its \`until\`; where it waits on no person, only on its date or on what falls due by then, record it again saying so (\`${DATE_ONLY_WORDS}\`) with the same \`until\`. Either leaves this list until its date, and needs no new record while that date is to come. Where it only queues the issue for you, it is yours to move.`;
  const parkLine =
    parked.length === 0
      ? ''
      : ` ${parked.length} issue${agrees(parked.length, ' is', 's are')} parked at \`needs_info\` for a person's answer or decision and nobody has been asked (${parked.map(at).join('; ')}): put the question to that person, or record a decision naming whom it waits on and until when (\`reason\` and \`until\`).`;
  return workLine + heldLine + parkLine;
}

const SERIOUS_ASK = `forge-runner api questions -X POST -d '{"issueId":"<id>","prompt":"<the question, naming the person>","serious":true,"options":[{"id":"a","label":"<one way>","authority":"writer","bindsTo":"project","executedBy":"agent"},{"id":"b","label":"<another>","authority":"writer","bindsTo":"project","executedBy":"agent"}],"recommendedOptionId":"a"}'`;
const ROOM_ASK = `forge-runner api projects/<projectId>/support/master-posts -X POST -d '{"rid":"<the room>","text":"<the question>"}'`;
const POST_ASKED = `forge-runner api projects/<projectId>/support/master-posts/<messageId>/asks -X POST -d '{"asks":"<its id>"}'`;
const RECORD_ASK = `forge-runner api issues/<id>/events -X POST -d '{"kind":"decision","contract":1,"fields":[{"key":"decision","value":"hold until <who> answers"},{"key":"why","value":"asked in chat by message <its message id>; no answer yet"}]}'`;
const RECORD_OUTSIDE_ASK = `forge-runner api issues/<id>/events -X POST -d '{"kind":"decision","contract":1,"fields":[{"key":"decision","value":"hold until <who> answers"},{"key":"why","value":"asked outside the room; no answer yet"},{"key":"asked-by","value":"<who asked>"},{"key":"asked-where","value":"<where, such as a direct message>"},{"key":"asked-at","value":"<when>"}]}'`;
const RECORD_CASE_ASK = `forge-runner api issues/<id>/events -X POST -d '{"kind":"decision","contract":1,"fields":[{"key":"decision","value":"hold until <who> answers"},{"key":"why","value":"asked by <who asked>, recorded in case <case id> message <n>; no answer yet"}]}'`;

export function unaskedWaitLine(waits: readonly UnaskedWaitOwed[] | undefined): string {
  if (!waits || waits.length === 0) return '';
  const named = waits.map((w) => `${w.key} on ${w.who}, ${w.hours} h at \`${w.status}\``);
  const ask = ` Where the matter is serious (${OWNER_ASK_LIST}), ask it as a question on the issue, \`${SERIOUS_ASK}\`, and the owner reads it on his Needs you; anything else is yours to decide, and a question to the person about it is refused \`QUESTION_AGENT_DECIDES\`.`;
  return ` Rule \`${waits[0]?.rule ?? 'person-wait-unasked'}\`: ${waits.length} issue${agrees(waits.length, ' waits', 's wait')} on a named person and nobody has asked them (${named.join('; ')}).${ask} Where it is a choice, decide it and record the decision on the issue. Where only that person can make the check (their own account or device, such as their mailbox), put it to them in the project's room in one block (guide \`room-reply\`, \`${ROOM_ASK}\`), then record the ask as a decision citing the post's chat message id (the post's reply names it as \`messageId\`), \`${RECORD_ASK}\`, and the issue reads as asked from then on; where you already asked them in chat, only record that ask. Where another seat asked them (another project's agent, or a person by direct message) and a message of a case your project has a seat in records it, record a decision citing that message as \`case <case id> message <n>\`, \`${RECORD_CASE_ASK}\`. Where no chat or case message records the ask, record who asked, where and when as the decision's three named parts, \`${RECORD_OUTSIDE_ASK}\`: all three, or it is refused naming the missing one; the words alone are no record. The owner is told at 12 hours of silence; if the issue does not wait on a person, record a decision that says what it does wait on.`;
}

export const PERSON_QUESTIONS_LISTED_MAX = 8;

function askedFact(asked: NonNullable<PersonQuestionOwed['facts']['asked']>): string {
  const by = [
    asked.messageId ? `by message ${asked.messageId}` : null,
    asked.ask ? `held by ask ${asked.ask}` : null,
  ].filter(Boolean);
  const kept = asked.keptAgainst ?? [];
  const where = `asked ${asked.to ? `of ${asked.to} ` : ''}${asked.at} in thread ${asked.thread} of room ${asked.rid}${by.length > 0 ? ` ${by.join(', ')}` : ''}${kept.length > 0 ? `, kept open against message${agrees(kept.length, '', 's')} ${kept.join(', ')}, read and found no answer to it` : ''}`;
  if (asked.reply) {
    return `${where}, answered there by ${asked.reply.by ?? 'the person asked'} in message ${asked.reply.message}: read it with \`forge-runner api 'projects/<projectId>/support/master-posts/threads/${asked.thread}?rid=${asked.rid}&message=${asked.reply.message}'\``;
  }
  return asked.replied
    ? `${where}, no reply tied to it yet: no later message in that thread quotes it or names its issue, an option or its subject; read them before putting it again`
    : `${where}, no answer yet`;
}

type Member = PersonQuestionOwed['facts'];

const ON_RECORD = {
  question: (r: NonNullable<Member['answeredOnRecord']>) =>
    `answered on the record as question ${r.ref} at ${r.at}`,
  decision: (r: NonNullable<Member['answeredOnRecord']>) =>
    `answered on the record by decision ${r.ref} on its issue at ${r.at}`,
  issue: (r: NonNullable<Member['answeredOnRecord']>) => `its issue ${r.ref} ended at ${r.at}`,
};

export function personQuestionsLine(questions: readonly PersonQuestionOwed[] | undefined): string {
  if (!questions || questions.length === 0) return '';
  const linked = new Map<string, PersonQuestionOwed[]>();
  const firsts: PersonQuestionOwed[] = [];
  for (const q of questions) {
    const first = q.facts.duplicateOf;
    if (first && questions.some((x) => x.id === first))
      linked.set(first, [...(linked.get(first) ?? []), q]);
    else firsts.push(q);
  }
  // one decision is one row: its repeats' asks, posts and record count for the original
  const members = (q: PersonQuestionOwed) => [q, ...(linked.get(q.id) ?? [])].map((m) => m.facts);
  const askedOf = (q: PersonQuestionOwed) =>
    members(q)
      .flatMap((m) => (m.asked ? [m.asked] : []))
      .sort((a, b) => a.at.localeCompare(b.at))[0] ?? null;
  const postsOf = (q: PersonQuestionOwed) =>
    [
      ...new Map(members(q).flatMap((m) => m.posts.map((p) => [p.messageId, p] as const))).values(),
    ].sort((a, b) => a.at.localeCompare(b.at));
  const recordOf = (q: PersonQuestionOwed) =>
    members(q).find((m) => m.answeredOnRecord)?.answeredOnRecord ?? null;
  const factsOf = (q: PersonQuestionOwed) => {
    const also = linked.get(q.id) ?? [];
    const asked = askedOf(q);
    const posts = postsOf(q);
    const record = recordOf(q);
    const facts = [
      `${q.facts.ageHours} h open`,
      q.on ? `on ${q.on}` : null,
      q.facts.namedDecider ? 'a named decider' : null,
      q.facts.heardSince
        ? `${q.facts.heardSince} message${agrees(q.facts.heardSince, '', 's')} in its thread since`
        : null,
      also.length > 0 ? `the same matter as ${also.map((x) => x.id).join(', ')}, one ask` : null,
      posts.length > 1
        ? `put in chat by ${posts.length} posts (${posts.map((p) => p.messageId).join(', ')}), one ask`
        : null,
      asked ? askedFact(asked) : null,
      record ? ON_RECORD[record.by](record) : null,
    ].filter(Boolean);
    return `${q.id} (${facts.join(', ')})`;
  };
  const stale = firsts.filter((q) => recordOf(q));
  const notes = firsts.filter((q) => !recordOf(q) && !askedOf(q) && q.facts.notAnAsk);
  const toAsk = firsts.filter((q) => !recordOf(q) && !askedOf(q) && !q.facts.notAnAsk);
  const asked = firsts.filter((q) => !recordOf(q) && askedOf(q));
  const named = toAsk.slice(0, PERSON_QUESTIONS_LISTED_MAX).map(factsOf);
  const more = toAsk.length - named.length;
  const askLine =
    toAsk.length === 0
      ? ''
      : ` ${toAsk.length} open question${agrees(toAsk.length, ' waits', 's wait')} on a person and no post has put ${agrees(toAsk.length, 'it', 'them')} to them (${named.join('; ')}${more > 0 ? `; and ${more} more, oldest first in \`forge-runner api questions?projectId=<projectId>&status=open\`` : ''}): core posts none of them. Read each (\`forge-runner api questions/<id>\`): put only a genuine owner decision to the owner yourself, once, in the room's language, in one block through the room bot (guide \`room-reply\`) and in the owner's daytime, naming the question in that post's \`asks\` (\`"asks":"<its id>"\`), and in \`ask.question\` where it reserves an ask (the tree's ask door takes \`question\` too), so it is recorded as asked, listed so with who was asked, and a second ask of it is refused while the first stands; one an earlier post of yours already put without naming it, made before the question was filed included, is recorded by that post's message id, never asked again: \`${POST_ASKED}\`; where the record already answers it, it repeats another open one, or it is no decision of theirs, answer it or void it with the reason (\`forge-runner api questions/<id>/void -X POST\`) instead of asking again.`;
  const shownAsked = asked.slice(0, PERSON_QUESTIONS_LISTED_MAX).map(factsOf);
  const askedLine =
    asked.length === 0
      ? ''
      : ` ${asked.length} open question${agrees(asked.length, ' was', 's were')} already put to ${agrees(asked.length, 'its', 'their')} person (${shownAsked.join('; ')}${asked.length > shownAsked.length ? `; and ${asked.length - shownAsked.length} more` : ''}): do not put ${agrees(asked.length, 'it', 'them')} again; where a reply came, read it and settle the question with it.`;
  const shownStale = stale.slice(0, PERSON_QUESTIONS_LISTED_MAX).map(factsOf);
  const staleLine =
    stale.length === 0
      ? ''
      : ` ${stale.length} open question${agrees(stale.length, ' is', 's are')} stale, the record already answering ${agrees(stale.length, 'it', 'them')} (${shownStale.join('; ')}${stale.length > shownStale.length ? `; and ${stale.length - shownStale.length} more` : ''}): put none of them to anyone; settle each by that record, answering it with what the record says, or void it with the reason (\`forge-runner api questions/<id>/void -X POST\`).`;
  const shownNotes = notes.slice(0, PERSON_QUESTIONS_LISTED_MAX).map(factsOf);
  const notesLine =
    notes.length === 0
      ? ''
      : ` ${notes.length} open question${agrees(notes.length, ' offers', 's offer')} no choice and ${agrees(notes.length, 'asks', 'ask')} nothing, not for the owner as it stands (${shownNotes.join('; ')}${notes.length > shownNotes.length ? `; and ${notes.length - shownNotes.length} more` : ''}): read each; a note or a criterion is no decision of anyone's, so void it with the reason (\`forge-runner api questions/<id>/void -X POST\`); put one to its person only where it is a genuine decision of theirs worded without a question mark.`;
  return askLine + askedLine + staleLine + notesLine;
}
