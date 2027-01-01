// Who holds an account on the product, or takes a step an agent must leave to a person (ISS-2396 c8,
// FB-1806, REQ-129 BC-2). A project asked for a person to tick a sign-up captcha answered with its test
// accounts and "ask nobody", and one asked for an account it did not hold sent the agent to the owner:
// a recorded holder is named with how to ask them, and with none, the coordinator or the master of the
// project that may hold it is asked before the owner.

import type { CapabilityAudience } from '@forge/contracts/capability-check';
import type { HolderKind, ProjectHolder } from '@forge/contracts/project-holders';

/** A want for a step only a person may take: a human check no agent passes itself. */
const HUMAN_STEP =
  /\b(captchas?|recaptcha|hcaptcha|turnstile|human (check|verification|step)|not a robot|(a|another) (person|human|someone) to)\b/i;

export function wantsHumanStep(want: string): boolean {
  return HUMAN_STEP.test(want);
}

const FILLER = new Set(['the', 'and', 'for', 'with', 'when', 'into', 'from', 'person', 'someone', 'account', 'accounts', 'test']);
const wordsOf = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !FILLER.has(w));

/**
 * The recorded holders of `kind` that name one of `things` in who they are or what they hold or do. A
 * human step with no holder named for it is answered by every step holder recorded: whoever takes the
 * project's human steps is the one to ask.
 */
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

/** The sentence naming each holder and how to ask them, or saying none is recorded and who is asked next. */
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
    (h) => `${kind === 'step' ? `${h.who} (${h.what})` : `${h.who} holds ${h.what}`}: ask them through ${h.ask}`,
  );
  return `This project records who to ask: ${named.join('; ')}.${tail}`;
}
