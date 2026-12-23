import vi from './promise-phrases.json' with { type: 'json' };

const words = (...alts: string[]) =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${alts.join('|')})(?![\\p{L}\\p{N}])`, 'iu');

const DO =
  'do|start|begin|build|fix|ship|send|finish|take|handle|work|land|deploy|release|pick|get|make|run|check|review|update|write|add|continue|report|post|look|be (?:done|built|shipped|fixed|sent|ready|deployed|released|started)';

export const PROMISE = words(
  ...vi.promise,
  ...vi.bareDo.map((opening) => `${opening} (?:${vi.do})`),
  "(?:i|we)(?: will|'ll| am going to| are going to|'m going to|'re going to)",
  `^[^\\p{L}\\p{N}]*(?:(?:ok|okay|then|and),? )?will (?:${DO})`,
  'will be (?:done|built|shipped|fixed|sent|ready|deployed|released|started)',
  '(?:held|deferred|moved|scheduled|queued|postponed|pushed|planned)(?: [\\p{L}]+){0,3} (?:to|until|for)',
  '(?:done|ready|shipped|fixed) (?:by|on)',
);
export const WAIT = words(
  ...vi.wait,
  'wait(?:s|ing)? (?:on|for)',
  'blocked (?:by|on)',
  'depends on',
  'pending',
  'after',
  'once',
  'until (?:the|he|she|they)',
  '(?:to|until) [\\d/-]+,? (?:for|because of|due to)',
);
export const NO_WAIT = words(
  'nothing (?:blocks|holds|is blocking)',
  'not (?:blocked|waiting)',
  vi.noWait,
);
export const LATER_DAY_REFUSED = words(
  "(?:will not|won't|not going to|never|do not|don't) (?:be )?(?:wait|moved?|defer(?:red)?|leave|left|hold|held|push(?:ed)?|postponed?)",
  vi.notLater,
);
export const DATE_CUE = words('by|on|until', vi.dateCue);
