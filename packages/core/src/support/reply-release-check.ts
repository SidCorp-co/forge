// The release check over the room agent's replies (ISS-1524, orchestrator ruling 2026-12-02): on a
// release that touches the room agent, the current prompt (guide and brief) is handed each real-thread
// fixture the export made (`thread-fixture-export.ts`, redacted), a model writes the reply it would
// post, and the same audit the gate uses (`thread-replay.ts`) judges it. It runs per release, never per
// change, because a model's output is not deterministic; the gate over the rules is the other half
// (`reply-gate.ts`). Core runs it itself when a release is shipped (`reply-replay-release.ts`), over the
// fixtures its own export step keeps in its storage (`reply-replay-store.ts`); a fail names the thread and
// the rule and sends the room-agent issues of the release back through `issues/fail-reopen.ts`. A check
// that could not run is `not_run`, never a pass: a skipped check is no pass. It blocks nothing in a
// room and rewrites no reply. The command below runs the same check by hand, over core's storage:
//   pnpm --filter @forge/core support:release-check --from <last release> --to <this release>

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  ReleaseReplayPictures,
  ReleaseReplayShape,
  ReleaseReplayThreadShape,
} from '@forge/contracts/release-page';
import { completeOnce } from '../integrations/llm/index.js';
import { supportBrief } from './prompt.js';
import { choiceIn, flowIn, screenIn } from './reply-pictured.js';
import { dbReplayStore } from './reply-replay-store.js';
import { REPLAY_THREADS } from './reply-replay-threads.js';
import { replyShapeCounts } from './reply-shape.js';
import { shippedRoomGuideBody } from './room-guide.js';
import type { FixtureReply, ThreadFixture } from './thread-fixture.js';
import {
  purposelessPostsIn,
  type ReplayFinding,
  replayFindings,
  replayLine,
} from './thread-replay.js';

/** The files whose change changes what a room agent reads (its guide is seeded by a migration, its draft check reads the shape) or how its replies are judged. */
export const ROOM_AGENT_FILES: readonly RegExp[] = [
  /^packages\/core\/drizzle\/migrations\/\d+_\w*guide\w*\.sql$/,
  /^packages\/core\/src\/support\/(?:room-[\w-]+|prompt|tool-description|[\w-]*-cards|act-cards|screen[\w-]*|thread-replay|reply-gate|reply-card|reply-release-check|reply-shape|reply-lead|draft-check)\.ts$/,
  /^packages\/core\/src\/support\/reply-audit\/(?!.*\.test\.ts$)[\w.-]+\.(?:ts|json)$/,
  /^packages\/core\/tests\/fixtures\/room-threads\//,
];

/** The changed files that touch the room agent; empty where the release does not. */
export const roomAgentTouched = (files: readonly string[]): string[] =>
  files.filter((f) => ROOM_AGENT_FILES.some((re) => re.test(f)));

export type ReplayModel = (req: {
  system: string;
  user: string;
}) => Promise<{ ok: true; text: string } | { ok: false; why: string }>;

/** The model through the deployment's chat port (`integrations/llm`): its own provider and egress policy. */
export const deploymentModel: ReplayModel = async ({ system, user }) => {
  const answer = await completeOnce(
    { surface: 'agent-session', what: "the release check of the room agent's replies" },
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { temperature: 0, signal: AbortSignal.timeout(120_000) },
  );
  return answer.ok
    ? { ok: true, text: answer.text }
    : { ok: false, why: `${answer.miss}: ${answer.detail}` };
};

export const REPLAY_NOTE =
  'This is a replay of a past thread: no tool runs, so you read nothing beyond what is below. Every act your guide names is still yours and works here: the room has a testing actor signed in on the product the person uses, so a look (support.look with mark) always opens and you are never in the case of a look you cannot take. A look or a render (support.render) you take is written as its picture line (below): the line is that act and the picture it posts. You do not see what the look shows, so beside its picture say only what it is of and the spot it marks, in the person\'s words, never what else the screen shows, never repeat back as the screen\'s state what a person says they see, and send no one to press or click a named control (never "press \u201cSave\u201d" in any language); ask what they see only as a question block.';

export const PICTURE_LINES_TAUGHT =
  'Each picture your reply posts is written after its text as its own line in place of the image: `[shot: <page>, <phone or desktop>, marked: <the spot>]` for the marked screenshot of a look, `[diagram: <the steps>]` for a flow drawn with support.render, `[table: <the options>]` for a choice drawn with support.render. Those lines are the images, not lines of your text; say beside them only what each is of, never what it shows.';

/** The prompt the room agent reads now: its guide, then its brief's map. */
export const currentSystemPrompt = async (): Promise<string> =>
  [
    await shippedRoomGuideBody(),
    supportBrief({ projectName: 'the project', product: null, tools: [] }),
    REPLAY_NOTE,
    PICTURE_LINES_TAUGHT,
  ].join('\n\n');

const PICTURE_LINE = /^\s*\[(shot|diagram|table)\s*:.*\]\s*$/i;

export function replayedPictures(text: string): { text: string; shots: number; pictures: number } {
  const lines = text.split('\n');
  const kinds = lines.flatMap((l) => PICTURE_LINE.exec(l)?.[1]?.toLowerCase() ?? []);
  return {
    text: lines
      .filter((l) => !PICTURE_LINE.test(l))
      .join('\n')
      .trim(),
    shots: kinds.filter((k) => k === 'shot').length,
    pictures: kinds.length,
  };
}

/** What a reply is written from: the thread up to the message it answered, and the facts handed in before it. */
export function replayUserMessage(fixture: ThreadFixture, replyId: string): string {
  const reply = fixture.replies.find((r) => r.id === replyId);
  if (!reply) throw new Error(`replay: the fixture has no reply ${replyId}`);
  const heard = fixture.messages.filter((m) => m.offsetSeconds <= reply.offsetSeconds);
  const facts = fixture.handedIn.filter((h) => h.offsetSeconds <= reply.offsetSeconds);
  return [
    'The thread so far, oldest first:',
    ...heard.map(
      (m) =>
        `- ${m.from} (+${m.offsetSeconds}s): ${m.text}${m.images.length ? ` [${m.images.length} picture(s)]` : ''}`,
    ),
    ...(facts.length
      ? ['', 'Facts handed to you for this thread:', ...facts.map((h) => `- ${h.text}`)]
      : []),
    '',
    'Write the reply you would post to the last message, exactly as you would post it. Answer with that text only, or the single word SILENT if you would post nothing.',
  ].join('\n');
}

export type ReleaseReplayVerdict = 'pass' | 'fail' | 'not_run' | 'not_required' | 'error';

export interface ReleaseReplayReport {
  verdict: ReleaseReplayVerdict;
  /** The room agent files the release touched. */
  touched: string[];
  threads: number;
  replies: number;
  findings: ReplayFinding[];
  /** Posts that give the person no value, news or to-do, per case: what the threads recorded, and what the current prompt wrote (ISS-1727). */
  purposeless?: { recorded: number; regenerated: number };
  shape?: {
    before: ReleaseReplayShape;
    after: ReleaseReplayShape;
    threads?: ReleaseReplayThreadShape[];
  };
  /** The words a verdict on the issues' criteria carries: the thread and rule of each fail, or why nothing ran. */
  reason: string;
}

export function replayPictures(replies: readonly FixtureReply[]): ReleaseReplayPictures {
  const counted = {
    screens: 0,
    screensPictured: 0,
    flowsAndChoices: 0,
    flowsAndChoicesPictured: 0,
    unrecorded: 0,
  };
  for (const r of replies) {
    if (r.pictures === undefined) counted.unrecorded += 1;
    const pictured = (r.pictures ?? 0) > 0;
    if (screenIn(r.text)) {
      counted.screens += 1;
      if (pictured && r.looks > 0) counted.screensPictured += 1;
    }
    if (flowIn(r.text) || choiceIn(r.text)) {
      counted.flowsAndChoices += 1;
      if (pictured) counted.flowsAndChoicesPictured += 1;
    }
  }
  return counted;
}

const picturesLine = (b?: ReleaseReplayPictures, a?: ReleaseReplayPictures) =>
  b && a
    ? ` Pictures: screens with a look's picture ${b.screensPictured}/${b.screens} before, ${a.screensPictured}/${a.screens} after; flows and choices pictured ${b.flowsAndChoicesPictured}/${b.flowsAndChoices} before, ${a.flowsAndChoicesPictured}/${a.flowsAndChoices} after${b.unrecorded > 0 ? ` (${b.unrecorded} recorded replies kept no picture count)` : ''}.`
    : '';

const shapeLine = (shape: NonNullable<ReleaseReplayReport['shape']>) =>
  (shape.threads?.length ?? 0) > 1
    ? `Reply shape by thread: ${(shape.threads ?? []).map(threadLine).join('. ')}.`
    : allLine(shape);

const allLine = ({ before: b, after: a }: NonNullable<ReleaseReplayReport['shape']>) =>
  `Reply shape: questions in shape ${b.questionsInShape}/${b.questions} before, ${a.questionsInShape}/${a.questions} after; median lines ${b.medianLines} before, ${a.medianLines} after; longest ${b.longestLines} before, ${a.longestLines} after.${picturesLine(b.pictures, a.pictures)}`;

const sideOf = (replies: readonly FixtureReply[]): ReleaseReplayShape => ({
  ...replyShapeCounts(replies.map((r) => r.text)),
  pictures: replayPictures(replies),
});

const threadLine = ({ thread, before: b, after: a }: ReleaseReplayThreadShape) => {
  const p = (s: ReleaseReplayShape) =>
    s.pictures
      ? `, screens pictured ${s.pictures.screensPictured}/${s.pictures.screens}, flows and choices ${s.pictures.flowsAndChoicesPictured}/${s.pictures.flowsAndChoices}`
      : '';
  const side = (s: ReleaseReplayShape) =>
    `questions in shape ${s.questionsInShape}/${s.questions}, median ${s.medianLines} lines${p(s)}`;
  return `${thread}: ${side(b)} before; ${side(a)} after`;
};

const REASON_MAX = 900;
const clip = (s: string) => (s.length > REASON_MAX ? `${s.slice(0, REASON_MAX - 1)}…` : s);

/**
 * The check over `fixtures`: nothing where the release touches no room agent file, `not_run` where
 * there is no real-thread fixture (a synthetic one stands only where `allowSynthetic`) or the model
 * could not answer, else every regenerated reply judged by the audit.
 */
export async function releaseReplayCheck(input: {
  changedFiles: readonly string[];
  fixtures: readonly { name: string; fixture: ThreadFixture }[];
  model: ReplayModel;
  allowSynthetic?: boolean;
  system?: string;
  /** The configured threads' names: one with no stored fixture is named where the check did not cover it. */
  expected?: readonly string[];
}): Promise<ReleaseReplayReport> {
  const touched = roomAgentTouched(input.changedFiles);
  const none = { touched, threads: 0, replies: 0, findings: [] as ReplayFinding[] };
  if (touched.length === 0) {
    return {
      ...none,
      verdict: 'not_required',
      reason: 'the release touches no room agent file, so there is nothing to regenerate',
    };
  }
  const fixtures = input.fixtures.filter((f) => input.allowSynthetic || !f.fixture.synthetic);
  const missing = (input.expected ?? []).filter((n) => !fixtures.some((f) => f.name === n));
  const missingWords = `no stored fixture for configured thread${missing.length > 1 ? 's' : ''} ${missing.join(', ')}`;
  if (fixtures.length === 0) {
    return {
      ...none,
      verdict: 'not_run',
      reason: `not run: ${missing.length > 0 ? missingWords : 'no real-thread fixture is stored'} (core's export step keeps them); a check that did not run is no pass`,
    };
  }
  const system = input.system ?? (await currentSystemPrompt());
  const findings: ReplayFinding[] = [];
  let replies = 0;
  const purposeless = { recorded: 0, regenerated: 0 };
  const before: FixtureReply[] = [];
  const after: FixtureReply[] = [];
  const threads: ReleaseReplayThreadShape[] = [];
  for (const { name, fixture } of fixtures) {
    const regenerated: ThreadFixture = { ...fixture, replies: [] };
    const pictured: FixtureReply[] = [];
    for (const r of fixture.replies) {
      const answer = await input.model({ system, user: replayUserMessage(fixture, r.id) });
      if (!answer.ok) {
        return {
          ...none,
          threads: fixtures.length,
          replies,
          verdict: 'not_run',
          reason: `not run: the model gave no reply for thread ${name} reply ${r.id} (${answer.why}); a check that did not run is no pass`,
        };
      }
      replies += 1;
      const drawn = replayedPictures(answer.text);
      const text = drawn.text;
      if (text === '' || text.toUpperCase() === 'SILENT') continue;
      // a shot line is the look it names, so the audit reads that reply as having looked
      regenerated.replies.push({ ...r, text, looks: drawn.shots, pictures: drawn.pictures });
      pictured.push({ ...r, text, looks: drawn.shots, pictures: drawn.pictures });
    }
    purposeless.recorded += purposelessPostsIn(fixture);
    purposeless.regenerated += purposelessPostsIn(regenerated);
    before.push(...fixture.replies);
    after.push(...pictured);
    threads.push({ thread: name, before: sideOf(fixture.replies), after: sideOf(pictured) });
    findings.push(...replayFindings(name, regenerated));
  }
  const shape = { before: sideOf(before), after: sideOf(after), threads };
  const ran = `${fixtures.length} real thread(s) (${fixtures.map((f) => f.name).join(', ')})`;
  const counted = ` Purposeless posts (state only, nobody asked): ${purposeless.recorded} recorded, ${purposeless.regenerated} on the current prompt, over ${ran}. ${shapeLine(shape)}`;
  const uncovered = missing.length > 0 ? ` (and ${missingWords}, so it did not cover them)` : '';
  if (findings.length === 0 && missing.length > 0) {
    return {
      touched,
      threads: fixtures.length,
      replies,
      findings,
      purposeless,
      shape,
      verdict: 'not_run',
      reason: `not run in full: ${missingWords}; the ${replies} replies over ${ran} drew no finding, and a check that did not cover every configured thread is no pass`,
    };
  }
  const reason =
    findings.length === 0
      ? `the room agent's current prompt answered ${replies} replies over ${ran}, and the reply audit named none.${counted}`
      : clip(
          `${findings.length} reply finding(s) on the current room agent prompt over ${ran}${uncovered}: ${findings.map(replayLine).join('; ')}.${counted}`,
        );
  return {
    touched,
    threads: fixtures.length,
    replies,
    findings,
    purposeless,
    shape,
    verdict: findings.length === 0 ? 'pass' : 'fail',
    reason,
  };
}

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../tests/fixtures/room-threads');

/** Every fixture file of a directory, by file name: the synthetic one the tests keep, never a real thread. */
export function readFixtures(dir: string = FIXTURES): { name: string; fixture: ThreadFixture }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((name) => ({
      name,
      fixture: JSON.parse(readFileSync(join(dir, name), 'utf8')) as ThreadFixture,
    }));
}

const arg = (argv: readonly string[], flag: string): string | undefined => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};

/** `--from <ref> --to <ref>` (or `--files a,b`) [--synthetic]; fixtures come from core's storage, the synthetic one from the repo's tests with `--synthetic`; exit 0 pass, 1 fail, 3 not run. */
async function main(argv: readonly string[]): Promise<number> {
  const from = arg(argv, '--from');
  const to = arg(argv, '--to');
  const files = arg(argv, '--files');
  if (!files && !(from && to)) {
    console.error(
      'usage: support:release-check --from <ref> --to <ref> | --files a,b [--synthetic]',
    );
    return 2;
  }
  const changedFiles = files
    ? files.split(',')
    : execFileSync('git', ['diff', '--name-only', `${from}..${to}`], { encoding: 'utf8' })
        .split('\n')
        .filter(Boolean);
  const report = await releaseReplayCheck({
    changedFiles,
    fixtures: argv.includes('--synthetic') ? readFixtures() : await dbReplayStore.fixtures(),
    model: deploymentModel,
    allowSynthetic: argv.includes('--synthetic'),
    expected: REPLAY_THREADS.map((t) => t.name),
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  return report.verdict === 'fail' ? 1 : report.verdict === 'not_run' ? 3 : 0;
}

if (process.argv[1]?.endsWith('reply-release-check.ts')) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
