// The later days a sentence names, in Vietnamese and English, read from the local day it was said (REQ-130 BC-7); a day is its UTC midnight.

import vi from './promise-phrases.json' with { type: 'json' };
import { DATE_CUE } from './promise-vocabulary.js';

const DAY_MS = 86_400_000;
const YEARLESS_AHEAD_MS = 62 * DAY_MS;

type Day = (m: RegExpMatchArray, today: number, sentence: string) => number | null;

const NOT_IN_WORD = '(?<![\\p{L}\\p{N}])';
const WORD_ENDS = '(?![\\p{L}\\p{N}])';
const CLAUSE_OPENS = '(?<=^[^\\p{L}\\p{N}]*|[,;:(]\\s*)';
const every = (source: string, flags = 'giu') =>
  new RegExp(`${NOT_IN_WORD}(?:${source})${WORD_ENDS}`, flags);
const opening = (source: string, flags: string) =>
  new RegExp(`${CLAUSE_OPENS}(?:${source})${WORD_ENDS}`, flags);

const mondayBased = (day: number) => (new Date(day).getUTCDay() + 6) % 7;
const inNextWeek = (today: number, weekday: number) =>
  today + (7 - mondayBased(today) + weekday) * DAY_MS;
const comingWeekday = (today: number, weekday: number) =>
  today + ((weekday - mondayBased(today) + 7) % 7 || 7) * DAY_MS;

function dated(today: number, day: number, month: number, year?: string): number | null {
  if (day < 1 || day > 31 || month < 1 || month > 12) return null;
  const at = (y: number) => Date.UTC(y, month - 1, day);
  if (year) return at(Number(year));
  const thisYear = new Date(today).getUTCFullYear();
  const next = [thisYear, thisYear + 1].map(at).find((ms) => ms >= today);
  return next !== undefined && next - today <= YEARLESS_AHEAD_MS ? next : null;
}

const numbered: Day = (m, today, sentence) => {
  const [day, month] = [Number(m[1]), Number(m[2])];
  const cued = m[3] || day > month || DATE_CUE.test(sentence.slice(0, m.index).slice(-12));
  return cued ? dated(today, day, month, m[3]) : null;
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const NTH = '(?:st|nd|rd|th)?';
const THE_VERB = 'may';
const inMonth = (today: number, day?: string, name = THE_VERB, year?: string) =>
  name === THE_VERB
    ? null
    : dated(today, Number(day), MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1, year);

const TODAY = every(`today|${vi.today}`, 'iu');
const HAPPENED = every(`${vi.happened}|was|were|had|i've|we've`, 'iu');
const TO_COME = every(`${vi.toCome}|will|i'll|we'll|going to`, 'iu');

function goneBy(m: RegExpMatchArray, today: number, weekday: number, sentence: string): boolean {
  if (weekday === mondayBased(today) && TODAY.test(sentence)) return true;
  const clause = sentence.slice(0, m.index).split(/[,;:]/).at(-1) ?? '';
  return HAPPENED.test(clause) && !TO_COME.test(clause);
}

const onWeekday =
  (weekdayOf: (name: string | undefined) => number): Day =>
  (m, today, sentence) => {
    const weekday = weekdayOf(m.groups?.day ?? m.groups?.short);
    if (goneBy(m, today, weekday, sentence)) return null;
    const next = m.groups?.next ?? m.groups?.shortNext;
    return next ? inNextWeek(today, weekday) : comingWeekday(today, weekday);
  };

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const FULL = '(?:mon|tues|wednes|thurs|fri|satur|sun)day';
const SHORT = 'mon|tues?|wed|thu(?:rs?)?|fri|sat|sun';
const DONE_THEN =
  '(?<!be )(?:shipped|fixed|done|landed|released|sent|merged|deployed|started|found|reported|failed|broke|was|were)';
const NO_ONE_DAY = `(?<!(?:last|past|previous|since|the|every|each|${DONE_THEN} on) )`;
const WEEKDAY = `${NO_ONE_DAY}(?:(?<next>next) )?(?<day>${FULL})(?!'s| (?:report|meeting|release|run|build))`;
const CUED_SHORT = `(?<!${DONE_THEN} )(?:on|by|until|till|(?<shortNext>next)|this) (?<short>${SHORT})`;
const weekday = onWeekday((name = '') => WEEKDAYS.indexOf(name.slice(0, 3).toLowerCase()));

const SUNDAY = 6;
const viWeekday = onWeekday((name) => {
  if (!name) return SUNDAY;
  return /\d/.test(name) ? Number(name) - 2 : vi.weekdays.indexOf(name.toLowerCase());
});
const VI_NEXT = `(?<next>${vi.ofNextWeek})?(?!${vi.gone})`;

const COUNTS: Record<string, number> = {
  ...{ a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5 },
  ...{ 'a couple of': 2, 'a few': 3 },
  ...vi.counts,
};
const UNITS: Record<string, number> = { day: 1, week: 7, month: 30, ...vi.units };
const either = (of: object) => Object.keys(of).join('|');
const ahead: Day = (m, today) => {
  const [count, unit] = [String(m[1]).toLowerCase(), String(m[2]).toLowerCase()];
  return today + (COUNTS[count] ?? Number(count)) * (UNITS[unit] ?? 1) * DAY_MS;
};

const tomorrow: Day = (_m, today) => today + DAY_MS;
const dayAfterTomorrow: Day = (_m, today) => today + 2 * DAY_MS;
const nextWeek: Day = (_m, today) => inNextWeek(today, 0);
const nextMonth: Day = (_m, today) => {
  const at = new Date(today);
  return Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1);
};
const SATURDAY = 5;
const weekend: Day = (_m, today) =>
  mondayBased(today) < SATURDAY ? comingWeekday(today, SATURDAY) : null;

const RULES: readonly (readonly [RegExp, Day])[] = [
  [/(?<![\d-])(\d{4}-\d{2}-\d{2})(?![\d-])/g, (m) => Date.parse(String(m[1]))],
  [/(?<![\d/.])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?![\d/])/g, numbered],
  [every(vi.numberedDay), numbered],
  [
    every(`(\\d{1,2})${NTH}(?: of)? (${MONTH})(?:,? (\\d{4}))?`),
    (m, today) => inMonth(today, m[1], m[2], m[3]),
  ],
  [
    every(`(${MONTH}) (\\d{1,2})${NTH}(?:,? (\\d{4}))?(?!:\\d)`),
    (m, today) => inMonth(today, m[2], m[1], m[3]),
  ],
  [every(`${vi.tomorrow}|tomorrow`), tomorrow],
  // a capital inside a clause is the name Mai, not the word for tomorrow
  [every(vi.tomorrowAlone, 'gu'), tomorrow],
  [opening('Mai', 'gu'), tomorrow],
  [every(`${vi.dayAfterTomorrow}|day after tomorrow`), dayAfterTomorrow],
  [every(`${vi.nextWeek}|next week`), nextWeek],
  [every(`${vi.nextMonth}|next month`), nextMonth],
  [every(`${vi.weekend}|(?:this|at the|on the|over the) weekend`), weekend],
  [every('in (\\d{1,2}|an?|one|two|three|four|five|a couple of|a few) (day|week|month)s?'), ahead],
  [every(`(\\d{1,2}|${either(vi.counts)}) (${either(vi.units)}) ${vi.ahead}`), ahead],
  [every(`${WEEKDAY}|${CUED_SHORT}`), weekday],
  [every(`(?<=(?:${vi.weekdayCue}) )(?:${vi.weekday})${VI_NEXT}`), viWeekday],
  [opening(`(?:${vi.weekday})${VI_NEXT}(?!${vi.openingOrdinal})`, 'giu'), viWeekday],
  [
    every(
      `(?<!(?:${vi.weekdayWrittenNotAfter}) )${vi.weekdayWritten}${VI_NEXT}(?!${vi.recurring})`,
      'gu',
    ),
    viWeekday,
  ],
];

export function laterDaysIn(sentence: string, today: number): number[] {
  return RULES.flatMap(([re, day]) =>
    [...sentence.matchAll(re)].flatMap((m) => day(m, today, sentence) ?? []),
  )
    .filter((ms) => ms > today)
    .sort((a, b) => a - b);
}

const WHEN = `tomorrow|next |this |${FULL}|(?:${MONTH}) \\d|\\d{1,2}${NTH} (?:${MONTH})|\\d{4}-\\d|\\d{1,2}/\\d`;
export const AFTER_A_DAY = new RegExp(`${NOT_IN_WORD}after (?=${WHEN})`, 'giu');
