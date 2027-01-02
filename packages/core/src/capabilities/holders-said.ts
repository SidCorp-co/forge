// Who holds a product account or takes a human step: named with how to ask, else a coordinator before the owner (ISS-2396 c8).

import type { CapabilityAudience } from '@forge/contracts/capability-check';
import type { HolderKind, ProjectHolder } from '@forge/contracts/project-holders';

// a step is read by what a person does at a sign-up, not by one word: "tick the Cloudflare checkbox" is the captcha too
const HUMAN_STEP = new RegExp(
  [
    'captchas?|recaptcha|hcaptcha|turnstile|not a robot',
    'human (check|verification|step|challenge)',
    '(a |another )?(person|human|someone|somebody) to',
    '(tick|click|check|solve|pass) (the |a )?([\\w-]+ )?(check ?box|challenge)',
    'cloudflare (check|challenge|verification)',
    '(phone|sms|identity|id)( number)? (check|verification)',
    '(sign[- ]?up|registration) (check|verification|challenge)',
  ]
    .map((alt) => `\\b(${alt})\\b`)
    .join('|'),
  'i',
);

export function wantsHumanStep(want: string): boolean {
  return HUMAN_STEP.test(want);
}

const FILLER = new Set([
  'the',
  'and',
  'for',
  'with',
  'when',
  'into',
  'from',
  'person',
  'someone',
  'account',
  'accounts',
  'test',
]);
const wordsOf = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !FILLER.has(w));

export function holdersFor(
  holders: readonly ProjectHolder[],
  kind: HolderKind,
  things: readonly string[],
): ProjectHolder[] {
  const ofKind = holders.filter((h) => h.kind === kind);
  const wanted = new Set(things.flatMap(wordsOf));
  const named = ofKind.filter((h) => wordsOf(`${h.who} ${h.what}`).some((w) => wanted.has(w)));
  return named.length > 0 || kind === 'account' ? named : ofKind;
}

const NEVER_PASS =
  'never pass a check meant for a human yourself, and never sign up around it with a test account';

function nobodyAsk(projectId: string, audience: CapabilityAudience): string {
  return audience === 'master'
    ? `ask the coordinator or the master of the project that may hold it (a handoff, POST /api/projects/${projectId}/channel/handoffs), and the owner only after they could not`
    : 'support.ask_master, whose master asks the coordinator or the master of the project that may hold it, and the owner only after they could not';
}

export function holdersSaid(
  holders: readonly ProjectHolder[],
  kind: HolderKind,
  projectId: string,
  audience: CapabilityAudience,
): string {
  const tail = kind === 'step' ? ` Do not offer a test account for it; ${NEVER_PASS}.` : '';
  if (holders.length === 0) {
    const what = kind === 'step' ? 'who takes this step' : 'who holds this account';
    return `Forge knows of no holder: this project records nobody as ${what}, so ${nobodyAsk(projectId, audience)}.${tail}`;
  }
  const named = holders.map(
    (h) =>
      `${kind === 'step' ? `${h.who} (${h.what})` : `${h.who} holds ${h.what}`}: ask them through ${h.ask}`,
  );
  return `This project records who to ask: ${named.join('; ')}.${tail}`;
}

export function holdersAskedOfOwner(
  holders: readonly ProjectHolder[],
  text: string,
  questionId: string,
): { holders: ProjectHolder[]; say: string } | null {
  const steps = wantsHumanStep(text) ? holdersFor(holders, 'step', [text]) : [];
  const named = [...new Set([...steps, ...holdersFor(holders, 'account', [text])])];
  if (named.length === 0) return null;
  const who = named.map((h) => `${h.who} (${h.what}): ask them through ${h.ask}`).join('; ');
  return {
    holders: named,
    say: `Asked of the owner, and this project records who else has it: ${who}. An account, a device or a human step is the owner's own only where no recorded holder has it and the seat asked first could not do it, so withdraw this question (POST /api/questions/${questionId}/void) and ask them there; come back to the owner only if they could not.`,
  };
}
