// The Forge Box door on MCP (ISS-1276): `forge_box` open, act, span, close and read, each calling what
// its REST route calls (`routes.ts`, `forge-runner box act`), so the two count as one door
// (`mcp/twins.ts`). Teaching, never forcing: core infers no criterion's need for a box; the agent
// chooses to open one.

import { BOX_ACT_REDACTABLE_FIELDS } from '@forge/contracts/boxes';
import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import { z } from 'zod';
import { principalAgency } from '../issues/index.js';
import { type ContextScopedMcpToolFactory, sourceOf, zodToMcpSchema } from '../lib/tool.js';
import { need } from '../lib/tool-args.js';
import { onArg, onResolved } from '../permissions/index.js';
import { agentAct } from './acts.js';
import { attachBox } from './attach.js';
import { setBoxRecording } from './recording.js';
import { redactBoxAct } from './redact.js';
import { closeBox, openBox, readBox } from './service.js';
import { signInBoxAs } from './sign-in.js';
import { markSpan } from './spans.js';

const ACTIONS = [
  'open',
  'act',
  'attach',
  'sign_in',
  'span',
  'record',
  'close',
  'read',
  'redact',
] as const;

const inputSchema = z.strictObject({
  action: z.enum(ACTIONS),
  projectId: z.uuid().optional().describe('open: the project'),
  boxId: z
    .uuid()
    .optional()
    .describe('act, attach, sign_in, span, record, close, read, redact: the box'),
  actId: z.uuid().optional().describe('redact: the act whose field is redacted'),
  field: z.enum(BOX_ACT_REDACTABLE_FIELDS).optional().describe('redact: command, stdout or stderr'),
  why: z.string().optional().describe('redact: why the field is redacted'),
  mode: z.string().optional().describe('open: browser, android, desktop or ios'),
  issueId: z.uuid().optional().describe('open: the issue the box tests'),
  criterion: z.number().int().min(1).optional().describe('open, span: the criterion number'),
  runId: z.string().optional().describe('open, act, attach, sign_in: your run (FORGE_RUN)'),
  viewport: z
    .strictObject({ width: z.number().int(), height: z.number().int() })
    .optional()
    .describe('open: a browser box’s size, e.g. 390×844, or an android box’s in dp, e.g. 360×720'),
  url: z.string().optional().describe('open: where a browser box starts'),
  app: z
    .string()
    .optional()
    .describe(
      'open: the build to install and launch: a path on the box’s device or an https URL of an ios box’s .app, .zip or .tar.gz, or an android box’s .apk',
    ),
  record: z
    .boolean()
    .optional()
    .describe('open: record the whole session (off by default); record: true starts, false stops'),
  environment: z
    .string()
    .optional()
    .describe('sign_in: the environment of the project to sign in to'),
  as: z
    .string()
    .optional()
    .describe('sign_in: the testing-profile actor; absent, the least privileged'),
  path: z
    .string()
    .optional()
    .describe('sign_in: the page to open once signed in, e.g. /contacts/1'),
  command: z.array(z.string()).optional().describe('act: the driver argv, e.g. ["click", "@e22"]'),
  edge: z.enum(['start', 'end']).optional().describe('span: start or end'),
});

export const BOX_CARDS = {
  open: {
    purpose:
      'Opens a Forge Box: a browser, Android, desktop or iPhone screen you use a UI in as a person would, which a person can watch live and take over.',
    situations: [
      {
        when: 'you build or judge a criterion a person sees (a page, an app screen, a desktop window)',
        do: "open a box in its mode with the issue and criterion (a builder at its first UI change, on its worktree's dev server), then drive it with `forge-runner box act <box> -- <command>`; where a box is slow, broken or not worth opening, the machine’s own browser is open to you too: attach the screenshots you take there",
        watch:
          'it answers BOX_SLOT_UNAVAILABLE with its place and reason when the device is busy: it starts on its own, read the box until it runs',
      },
    ],
    practice: [
      'Name the mode (browser, android, desktop, ios), the issue and the criterion. A browser box takes a viewport (390×844) and a url; an android box a viewport in dp (360×720) and its store .apk as `app`; an ios box its simulator build as `app`. A mode the device lacks is refused BOX_MODE_UNAVAILABLE.',
      'Nothing records unless asked: leave `record` off and mark a span for each criterion you show, which records its own clip; `record: true` only when the whole session is evidence.',
      'It reads opening until its screen answers: read it until agent. One failed BOX_DEVICE_GONE names the box its request goes on as. Close the box once the criterion is shown.',
    ],
    example: {
      projectId: '<project uuid>',
      mode: 'browser',
      issueId: '<issue id>',
      criterion: 2,
      viewport: { width: 390, height: 844 },
      url: 'http://localhost:5173',
      runId: '<your run>',
    },
    restExample: {
      mode: 'browser',
      issueId: '<issue id>',
      criterion: 2,
      viewport: { width: 390, height: 844 },
      url: 'http://localhost:5173',
      runId: '<your run>',
    },
    redFlag:
      'A screen proven by a render test, or looked at in a browser whose screenshots never reached the issue.',
    family: 'issue-work',
    audience: ['master', 'run', 'person'],
    scenarios: ['a screen proven by a private script and a clip cut by hand'],
  },
  act: {
    purpose:
      'Runs one driver command on your box (agent-browser, agent-device or agent-desktop): what `forge-runner box act` and MCP forge_box call.',
    situations: [
      {
        when: 'you drive a box: snapshot, click, fill, type, open',
        do: 'send the command as its argv; a read (snapshot, get, screenshot, wait) always answers',
      },
      {
        when: 'your act is refused BOX_HELD_BY_PERSON',
        do: 'a person holds the box: wait and read (snapshot, get) until it reads agent again, then read what they did in the acts feed (`?by=person`) and go on from where they left it',
        watch:
          'never retry the write in a loop, and never open a second box to get around the hold',
      },
    ],
    practice: [
      'The answer carries `personActed` after a hand-back: read that feed before your next write.',
      'A slow command answers `pending`; read it later in GET /api/boxes/:id/acts. No act is refused for the box’s tier: an undeclared box is development, and such a write is kept with a `warning`.',
      'After each change, screenshot and look: layout, copy, the empty, error and loading states, and phone width (`set viewport 390 844`). On android, `set keyboard gboard` and `set viewport 360 720` (dp), then `phone shot --keyboard`, which fails on a hidden keyboard.',
    ],
    example: { boxId: '<box id>', command: ['click', '@e22'], runId: '<your run>' },
    restExample: { command: ['click', '@e22'], runId: '<your run>' },
    redFlag: 'Retrying a refused write while a person holds the box.',
    family: 'issue-work',
    audience: ['master', 'run', 'person'],
    scenarios: ['an agent click while a person held the box'],
  },
  attach: {
    purpose:
      "Gives an agent on the box's device the box's CDP URL, adb socket or X display, so its own tool drives the screen the person watches.",
    situations: [
      {
        when: 'you drive an android app with your own adb and a person should see it',
        do: 'attach and run adb against the socket it answers: `ADB_SERVER_SOCKET=<adb> adb -s <serial> shell input tap 100 200`',
        watch:
          'while a person holds the box input, am, installs and pushes answer BOX_HELD_BY_PERSON; screencap and uiautomator dump still answer',
      },
      {
        when: 'you drive a desktop app with your own X tools and a person should see it',
        do: 'attach and point them at the display it answers: `DISPLAY=<display> xdotool mousemove 100 200 click 1`',
        watch:
          'while a person holds the box a new X connection is refused naming BOX_HELD_BY_PERSON, and input on one opened before answers BadAccess; read it with act snapshot',
      },
      {
        when: 'you already drive browsers with Playwright or chrome-devtools-mcp and the screen is one a person should see',
        do: 'attach to your box and connect the tool to the URL it answers (`chromium.connectOverCDP(url)`, `chrome-devtools-mcp --browserUrl url`); a browser of your own on the machine is allowed too, where nobody needs to watch',
        watch:
          'while a person holds the box your tool’s input and navigation answer BOX_HELD_BY_PERSON and the page does not move; reads still answer',
      },
    ],
    practice: [
      'The act door comes first: agent-browser’s snapshot and refs are compact for an agent. Attach only when a flow you already have is worth keeping.',
      'Only an agent on the box’s device attaches (BOX_ATTACH_REMOTE elsewhere), and not an ios box (BOX_ATTACH_UNAVAILABLE): use act for it.',
      'Every write your tool makes reaches the box’s feed `via: cdp`, `adb` or `x11` by its name; a refused one reads refused.',
    ],
    example: { boxId: '<box id>', runId: '<your run>' },
    restExample: { runId: '<your run>' },
    redFlag: 'A refused CDP write retried in a loop while a person holds the box.',
    family: 'issue-work',
    audience: ['master', 'run'],
    scenarios: ['a Playwright flow that launched its own headless Chrome nobody could watch'],
  },
  sign_in: {
    purpose:
      'Signs a browser box in to a project environment as a testing-profile actor; core places the session, so no secret is in an act.',
    situations: [
      {
        when: 'a page you must show sits behind a sign-in (the box lands on /login), on an environment the project runs',
        do: 'open a browser box, then sign_in with the environment, optionally `as` (an actor of its testing profile; absent, the least privileged) and the `path` to open; the answer names the actor, the page it landed on and the screenshot attached to the issue',
        watch:
          'never type a password or paste a cookie, token or storage state into an act: an act is on the record, and `state load` does not sign a box in',
      },
      {
        when: 'it is refused BOX_SIGN_IN_NOT_HELD',
        do: 'read what it says the environments hold (address, testing profile, actors) and name one of those; a credential the project does not hold is a handoff to its owner, never a secret you supply',
      },
    ],
    practice: [
      'Only a browser box signs in, and only to an environment of its own project that has an address: the build on your worktree has none, so sign in on the environment that runs it.',
      'BOX_SIGN_IN_FAILED says the sign-in gave no session, or the page, once settled, stands on its sign-in page or says it is not signed in; the box stays as it is.',
      'The session rests in no stored row: the feed shows each value as [session] and keeps no output.',
    ],
    example: {
      boxId: '<box id>',
      environment: 'dev',
      as: 'member',
      path: '/contacts/1',
      runId: '<your run>',
    },
    restExample: { environment: 'dev', as: 'member', path: '/contacts/1', runId: '<your run>' },
    redFlag:
      'A password, cookie or storage state typed into a box act, or a box left on /login while the report says the page was seen.',
    family: 'issue-work',
    audience: ['master', 'run'],
    scenarios: ['a master that held a judge-login session and still landed on /login'],
  },
  span: {
    purpose:
      "Marks a criterion's demonstration; the span records itself, and Forge attaches its clip and opening still to the issue.",
    situations: [
      {
        when: 'you are about to show a criterion on a box',
        do: "mark the criterion's span start, show it, mark its end, then cite the attached clip in the verdict's evidence",
        watch:
          "the span's start begins the recording and its end stops it, so a clip needs no recording left running",
      },
    ],
    practice: [
      'Record a span when the clip is a criterion’s evidence, never exploratory work: explore first, then mark the span and show it.',
      'A span longer than the release page ceiling keeps its last 20 seconds: keep the demonstration short.',
      'The clip attaches as box-<box>-c<n>-<span>.mp4 with a .png still; cite it by name, id or download URL (VERDICT_CLIP_REQUIRED reads it there).',
    ],
    example: { boxId: '<box id>', criterion: 2, edge: 'start' },
    restExample: { criterion: 2, edge: 'start' },
    redFlag: 'Cutting a clip by hand for a criterion you just showed on a box.',
    family: 'issue-work',
    audience: ['master', 'run', 'person'],
    scenarios: ["a criterion's span marked on a box"],
  },
  record: {
    purpose:
      "Starts or stops a box's recording. Nothing records by default, because recording costs the device's resources; a span records its own clip.",
    situations: [
      {
        when: 'the whole session, not one criterion, is the evidence (a flow a person must replay)',
        do: 'turn recording on with record: true, and off with record: false when that part is done',
        watch:
          'a recording you turned on keeps running past every span’s end until you stop it or close the box',
      },
    ],
    practice: [
      'For a criterion’s clip, mark its span instead: the span starts and stops the recording itself.',
      'Never record exploratory work: it costs disk and CPU and no verdict reads it.',
    ],
    example: { boxId: '<box id>', record: true },
    restExample: { on: true },
    redFlag: 'Recording a whole session to cut one criterion’s clip from it.',
    family: 'issue-work',
    audience: ['master', 'run', 'person'],
    scenarios: ['a browser box that recorded 21 MB nobody asked for'],
  },
  close: {
    purpose:
      'Closes a box: the device reaps every process it started; a recording someone asked for is sent to the issue, the rest stays on the device until the issue ends.',
    situations: [
      {
        when: 'the criteria you opened a box for are shown',
        do: 'close the box so its room goes to the next request',
      },
    ],
    practice: ['A waiting box closed leaves the queue at once.'],
    example: { boxId: '<box id>' },
    restExample: { reason: 'criteria 2 and 3 shown' },
    redFlag:
      'A box left open after its criteria are shown, holding room another request waits for.',
    family: 'issue-work',
    audience: ['master', 'run', 'person'],
    scenarios: ['a box closed once its criterion was shown'],
  },
  read: {
    purpose:
      'Reads a box: its state, who holds it and since when, its place in the queue, its view.',
    situations: [
      {
        when: 'your box waits (BOX_SLOT_UNAVAILABLE) or a person holds it',
        do: 'read it until it stands at agent; its queue names its place and the health reason it waits on',
      },
    ],
    practice: [
      'A waiting box starts on its own when the device’s health leaves room: never open a second one.',
    ],
    example: { boxId: '<box id>' },
    redFlag: 'Opening another box because the first one waits.',
    family: 'issue-work',
    audience: ['master', 'run', 'person'],
    scenarios: ['a box that waited on CPU pressure, read until it ran'],
  },
  redact: {
    purpose:
      'Redacts one field of a stored box act (command, stdout or stderr) from every read of it, recording who redacted it, when and why.',
    situations: [
      {
        when: 'an act holds a secret in plain text: a value stored before masking, or one no run was handed',
        do: 'as a project admin, redact that act’s field naming why; each field is its own call',
        watch:
          'a value Forge handed a run already reads as [secret <name>] in every act; read the feed before redacting',
      },
    ],
    practice: [
      'Find the act in GET /api/boxes/:id/acts by its seq and verb, never by printing the value: a snapshot holds what was typed in its stdout, a fill or type its command.',
      'A non-admin is refused PERMISSION_FORBIDDEN naming project.admin.',
    ],
    example: {
      boxId: '<box id>',
      actId: '<act id>',
      field: 'stdout',
      why: 'a test password typed into a field',
    },
    restExample: { field: 'stdout', why: 'a test password typed into a field' },
    redFlag: 'Pasting the leaked value into a comment or a why to point at it.',
    scenarios: ['a test password typed into an Email field and stored in the act record'],
    family: 'issue-work',
    audience: ['master', 'person'],
  },
} satisfies Record<string, CapabilityCardBody>;

const DESCRIPTION = [
  'Forge Box: a browser, Android or desktop screen you test a UI in, which a person watches live from Forge and can take over.',
  'open {projectId, mode, issueId, criterion, runId, viewport?, url?, app?, record?}: a box, opening until it is ready, or BOX_SLOT_UNAVAILABLE naming its place and why while it waits.',
  'act {boxId, command, runId}: one driver command; a write is refused BOX_HELD_BY_PERSON while a person holds the box, a read always answers.',
  'attach {boxId, runId}: for an agent on the box’s device, a browser box’s CDP URL for Playwright connectOverCDP or chrome-devtools-mcp --browserUrl; the hold still binds and its writes reach the feed via cdp.',
  'sign_in {boxId, environment, as?, path?, runId}: core signs a browser box in to the project environment as a testing-profile actor, reading the credential itself; nothing secret is passed, a credential the project does not hold is refused BOX_SIGN_IN_NOT_HELD naming what its environments hold, and the screenshot is attached to the issue.',
  "span {boxId, criterion, edge}: mark a criterion's demonstration; a span records its own clip, which attaches to the issue with its still.",
  'record {boxId, record}: start or stop recording; nothing records unless asked, so record a span, not exploratory work.',
  'close {boxId}; read {boxId}.',
  'redact {boxId, actId, field, why}: a project admin redacts one field of a stored act (command, stdout or stderr), recorded with who, when and why.',
].join(' ');

export const forgeBoxTool: ContextScopedMcpToolFactory = (ctx) => ({
  name: 'forge_box',
  reach: 'project',
  route: '/api/boxes',
  grant: {
    byAction: Object.fromEntries(
      ACTIONS.map((a) => [a, a === 'read' ? 'pipeline:read' : 'pipeline:write']),
    ),
  },
  permission: {
    byAction: {
      open: onArg('project.write'),
      act: onResolved('project.write', "the box's project, found from the box"),
      attach: onResolved('project.write', "the box's project, found from the box"),
      sign_in: onResolved('project.write', "the box's project, found from the box"),
      span: onResolved('project.write', "the box's project, found from the box"),
      record: onResolved('project.write', "the box's project, found from the box"),
      close: onResolved('project.write', "the box's project, found from the box"),
      read: onResolved('project.read', "the box's project, found from the box"),
      redact: onResolved('project.admin', "the box's project, found from the box"),
    },
  },
  description: DESCRIPTION,
  inputSchema: zodToMcpSchema(inputSchema),
  cards: BOX_CARDS,
  source: sourceOf(import.meta.url),
  handler: async (args) => {
    const input = inputSchema.parse(args);
    const actor = { userId: ctx.principal.userId, agency: principalAgency(ctx.principal) };
    const boxId = () => need({ boxId: input.boxId }, input.action, 'boxId').boxId;
    switch (input.action) {
      case 'open':
        return {
          box: await openBox(
            actor,
            need({ projectId: input.projectId }, 'open', 'projectId').projectId,
            {
              mode: need({ mode: input.mode }, 'open', 'mode').mode,
              ...(input.issueId ? { issueId: input.issueId } : {}),
              ...(input.criterion ? { criterion: input.criterion } : {}),
              ...(input.runId ? { runId: input.runId } : {}),
              ...(input.viewport ? { viewport: input.viewport } : {}),
              ...(input.url ? { url: input.url } : {}),
              ...(input.app ? { app: input.app } : {}),
              ...(input.record !== undefined ? { record: input.record } : {}),
            },
          ),
        };
      case 'act':
        return agentAct(
          actor,
          boxId(),
          need({ command: input.command }, 'act', 'command').command,
          input.runId,
        );
      case 'attach':
        return attachBox(actor, ctx.principal.deviceId ?? null, boxId(), input.runId);
      case 'sign_in':
        return signInBoxAs(
          actor,
          boxId(),
          {
            environment: need({ environment: input.environment }, 'sign_in', 'environment')
              .environment,
            ...(input.as ? { as: input.as } : {}),
            ...(input.path ? { path: input.path } : {}),
          },
          input.runId,
        );
      case 'span':
        return {
          span: await markSpan(
            actor,
            boxId(),
            need({ criterion: input.criterion }, 'span', 'criterion').criterion,
            need({ edge: input.edge }, 'span', 'edge').edge,
          ),
        };
      case 'record':
        return {
          box: await setBoxRecording(
            boxId(),
            actor,
            need({ record: input.record }, 'record', 'record').record,
          ),
        };
      case 'close':
        return { box: await closeBox(boxId(), actor) };
      case 'read':
        return { box: await readBox(boxId(), actor) };
      case 'redact':
        return {
          act: await redactBoxAct(
            actor,
            boxId(),
            need({ actId: input.actId }, 'redact', 'actId').actId,
            {
              field: need({ field: input.field }, 'redact', 'field').field,
              why: need({ why: input.why }, 'redact', 'why').why,
            },
          ),
        };
    }
  },
});
