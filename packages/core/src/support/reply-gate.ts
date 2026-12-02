// The gate over the room agent's reply rules (ISS-1524, orchestrator ruling 2026-12-02): replaying a
// stored reply cannot go red when the room agent changes, so the gate runs the CURRENT audit over
// fixture INPUTS instead: a thread's messages and the facts a master handed in, with one planted bad
// reply per rule that must be named by that rule, one good reply that must pass, and the rule's
// teaching still in the texts the agent reads (guide, brief). Change a rule's text or the audit
// and a case goes red naming the rule. Deterministic, so it runs on every change that touches the
// room agent (the @direct-test-of lines of `reply-gate.test.ts`); the model's own replies are the
// release check's (`reply-release-check.ts`). It teaches: nothing here blocks or rewrites a reply.

import { ROOM_AGENT_GUIDE } from '../guides/room-agent-guide.js';
import { supportBrief } from './prompt.js';
import {
  THREAD_FIXTURE_MASKING,
  THREAD_FIXTURE_SCHEMA,
  type ThreadFixture,
} from './thread-fixture.js';
import { type ReplayFinding, type ReplayRule, replayFindings } from './thread-replay.js';

/** What the room agent reads of its rules: the guide's body and the brief's map. */
export interface RoomAgentTexts {
  guide: string;
  brief: string;
}

const flat = (s: string): string => s.split(/\s+/).join(' ');

/** The texts as they stand now. */
export function currentRoomAgentTexts(): RoomAgentTexts {
  return {
    guide: flat(ROOM_AGENT_GUIDE.body),
    brief: flat(supportBrief({ projectName: 'the project', product: null, tools: [] })),
  };
}

/** One rule: the teaching it stands on, and a planted bad reply and a good one over the same inputs. */
export interface RuleCase {
  rule: ReplayRule;
  /** The words of the texts that teach it: each must still be there, or the rule is no longer taught. */
  taught: readonly string[];
  /** What the thread held: the member's message, and the facts core or a master handed in. */
  message: string;
  handedIn: readonly string[];
  /** Looks at a screen the reply's turn took. */
  looks: number;
  bad: string;
  good: string;
}

export const RULE_CASES: readonly RuleCase[] = [
  {
    rule: 'short',
    taught: ['Short is the rule', 'no paragraph runs past 3 lines'],
    message: 'Is the sign-in working again?',
    handedIn: ['Fact for the agent: the sign-in was fixed at 09:10.'],
    looks: 1,
    bad: `${'The sign-in page loads and the form is there and we are looking at it now. '.repeat(8)}`,
    good: 'Yes, sign-in works again.',
  },
  {
    rule: 'one_voice',
    taught: ['The person knows one voice', 'never name a master'],
    message: 'Who is fixing my order?',
    handedIn: ['Fact for the agent: the order is placed again.'],
    looks: 0,
    bad: 'The master handed it over to the team and the builder placed it again.',
    good: 'Your order is placed again; you will see it shortly.',
  },
  {
    rule: 'no_box_path',
    taught: ['never a file path or a link to a file on a box'],
    message: 'Can you show me the error?',
    handedIn: [],
    looks: 1,
    bad: 'The picture is at /home/dev/shots/error.png.',
    good: 'The error reads "payment declined"; the picture is above.',
  },
  {
    rule: 'look_before_screen_claim',
    taught: ['What a screen shows is said from a look, or not said'],
    message: 'Do I have a save button?',
    handedIn: [],
    looks: 0,
    bad: 'The save button is visible on the page.',
    good: 'I have not looked at the screen yet; one moment.',
  },
  {
    rule: 'no_grant_talk',
    taught: ['a grant you lack'],
    message: 'Can you change my plan?',
    handedIn: [],
    looks: 0,
    bad: 'I do not have permission to change plans; my grant does not allow it.',
    good: 'I will change your plan and tell you when it is done.',
  },
  {
    rule: 'no_ui_directions',
    taught: ['a step that needs a workaround'],
    message: 'How do I turn the flag on in Forge?',
    handedIn: [],
    looks: 1,
    bad: 'Go to the Forge settings page and click "Save".',
    good: 'I turned the flag on for you; it is live now.',
  },
];

/** The fixture a case's inputs make: one thread, one member, one reply. */
export function caseFixture(c: RuleCase, reply: string): ThreadFixture {
  return {
    schema: THREAD_FIXTURE_SCHEMA,
    synthetic: true,
    label: `SYNTHETIC: the ${c.rule} case`,
    roomKind: 'support',
    masking: { ...THREAD_FIXTURE_MASKING, redactions: { email: 0, number: 0, name: 0, secret: 0 } },
    messages: [{ id: 'm1', offsetSeconds: 0, from: 'member-1', text: c.message, images: [] }],
    handedIn: c.handedIn.map((text, i) => ({ offsetSeconds: 10 + i, text })),
    replies: [
      { id: 'r1', offsetSeconds: 30, to: 'm1', turn: 'turn-1', text: reply, looks: c.looks },
    ],
  };
}

/** What the gate runs over: the audit and the texts, each replaceable so a test can plant a change. */
export interface GateWorld {
  texts: RoomAgentTexts;
  audit: (thread: string, fixture: ThreadFixture) => ReplayFinding[];
}

export const currentGateWorld = (): GateWorld => ({
  texts: currentRoomAgentTexts(),
  audit: replayFindings,
});

/** One red of the gate, naming the rule and what went wrong. */
export interface GateFailure {
  rule: ReplayRule;
  what: 'not_taught' | 'bad_not_named' | 'good_not_passed';
  why: string;
}

/** Every case the world fails; empty where the rules are taught and the audit tells bad from good. */
export function gateFailures(
  world: GateWorld,
  cases: readonly RuleCase[] = RULE_CASES,
): GateFailure[] {
  const out: GateFailure[] = [];
  const all = `${world.texts.guide}\n${world.texts.brief}`;
  for (const c of cases) {
    const thread = `gate-${c.rule}`;
    for (const words of c.taught) {
      if (!all.includes(words)) {
        out.push({
          rule: c.rule,
          what: 'not_taught',
          why: `the room agent's guide and brief no longer say "${words}"`,
        });
      }
    }
    const bad = world.audit(thread, caseFixture(c, c.bad));
    if (!bad.some((f) => f.rule === c.rule)) {
      out.push({
        rule: c.rule,
        what: 'bad_not_named',
        why: `the audit no longer names ${c.rule} on the planted reply "${c.bad.slice(0, 60)}"`,
      });
    }
    const good = world.audit(thread, caseFixture(c, c.good));
    if (good.length > 0) {
      out.push({
        rule: c.rule,
        what: 'good_not_passed',
        why: `the audit fails the good reply "${c.good}" on ${good.map((f) => f.rule).join(', ')}`,
      });
    }
  }
  return out;
}

export const gateLine = (f: GateFailure): string => `rule ${f.rule} ${f.what}: ${f.why}`;
