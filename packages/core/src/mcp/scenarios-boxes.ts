// The scenarios of the Forge Box doors (ISS-1276, `boxes/tool.ts`). The doors are new, so no agent
// call is on record yet; each scenario is the situation the issue measured or recorded (ISS-1276's
// evidence, sid-xeon-1, 2026-11-17), with the good use its card teaches.

import type { CardScenario } from '../lessons/index.js';

const ISSUE = 'ISS-1276, 2026-11-17 (sid-xeon-1 measurements and the owner’s brief)';

export const BOX_SCENARIOS: readonly CardScenario[] = [
  {
    name: 'a screen proven by a private script and a clip cut by hand',
    card: 'box.open',
    source: `${ISSUE}: judges cut clips by hand and nobody could watch an agent's UI session; ISS-1320, 2026-11-18: builders proved screens with jsdom render tests and left the box to the judge`,
    situation: 'A run must build or judge a criterion that shows on a screen of the product',
    bad: 'the run proved it with a render test and a private Playwright script, and cut a clip by hand',
    good: "open a box with the issue and criterion from the first UI change, on the worktree's dev server, and drive it with forge-runner box act",
    teaches: [
      /open a box in its mode with the issue and criterion/i,
      /a builder at its first UI change/i,
      /attach the screenshots you take there/i,
    ],
  },
  {
    name: 'an agent click while a person held the box',
    card: 'box.act',
    source: `${ISSUE}: agent-browser ran the agent's commands at 13–158 ms while a person clicked, with no lock`,
    situation: 'A person took control of the box the run was driving',
    bad: "the agent's click landed in the middle of the person's input and moved the counter",
    good: 'wait and read until the box reads agent again, then read what the person did',
    teaches: [/wait and read/i, /\?by=person/, /never retry the write in a loop/i],
  },
  {
    name: 'a master that held a judge-login session and still landed on /login',
    card: 'box.sign_in',
    source:
      'ISS-2024, 2026-12-22 (the sid-growth master opened box 9d106a4a, reached /contacts/{id} and was sent to /login: `state load` set a path and applied nothing, and a pasted cookie would put a production session in the act record)',
    situation: 'A master must show a page of the running build that sits behind a sign-in',
    bad: 'it loaded a storage state with `state load`, or would have pasted a cookie into an act, and the box stayed on /login',
    good: 'sign the box in with sign_in naming the environment and the actor, so core places the session and the answer names the page it landed on',
    teaches: [/sign_in with the environment/i, /never type a password/i, /BOX_SIGN_IN_NOT_HELD/],
  },
  {
    name: 'a Playwright flow that launched its own headless Chrome nobody could watch',
    card: 'box.attach',
    source:
      'ISS-1322, 2026-11-18 (owner: agents should use the box instead of their own headless browsers, and reuse Playwright, Chrome MCP and the drivers they have)',
    situation: 'A run that already has a Playwright flow must show a page a person should watch',
    bad: 'the run launched a private headless Chrome for its flow, so nobody saw it and the hold never bound it',
    good: 'attach to the box and connect the flow to the CDP URL it answers',
    teaches: [/attach to your box/i, /where nobody needs to watch/i, /BOX_HELD_BY_PERSON/],
  },
  {
    name: "a criterion's span marked on a box",
    card: 'box.span',
    source: `${ISSUE}: a verdict owes a clip (VERDICT_CLIP_REQUIRED) that a judge cut by hand`,
    situation: 'The run is about to show criterion 2 on its box',
    good: "mark the span's start, show it, mark its end, and cite the attached clip",
    teaches: [
      /mark the criterion's span start/i,
      /cite the attached clip/i,
      /never exploratory work/i,
    ],
  },
  {
    name: 'a browser box that recorded 21 MB nobody asked for',
    card: 'box.record',
    source:
      'ISS-1321, 2026-11-18 (sid-xeon-1: browser box 244e9ddf wrote session.webm of 21 MB in about 8 minutes; owner: recording costs resources, so it is optional)',
    situation: 'A run wants one criterion’s clip from a box it explores for a while first',
    bad: 'the box recorded its whole session so that one clip could be cut from it',
    good: 'leave recording off, and mark the criterion’s span, which records its own clip',
    teaches: [/mark its span instead/i, /never record exploratory work/i],
  },
  {
    name: 'a box that waited on CPU pressure, read until it ran',
    card: 'box.read',
    source: `${ISSUE}: at the limit a request waits, and the wait is visible (owner: at the limit, a request waits)`,
    situation:
      'An open answered BOX_SLOT_UNAVAILABLE: the box waits 2nd because CPU pressure is over the ceiling',
    bad: 'a second box opened for the same criterion while the first waited',
    good: 'read it until it stands at agent; it starts on its own',
    teaches: [/read it until it stands at agent/i, /never open a second one/i],
  },
  {
    name: 'a box closed once its criterion was shown',
    card: 'box.close',
    source: `${ISSUE}: the device's room is shared by every box request; a box left open holds it`,
    situation: 'Every criterion the box was opened for is shown and attached',
    good: 'close the box so its room goes to the next request',
    teaches: [/close the box/i],
  },
  {
    name: 'a test password typed into an Email field and stored in the act record',
    card: 'box.redact',
    source:
      'ISS-2356, 2026-12-29 (reported by roto: sidpeak device judge run b4e50f05 on Android box 5dcf010f typed a handed test password into the Email field at about 12:03Z, and the snapshot stored it in plain text)',
    situation:
      'A stored box act holds a secret value in plain text, written before the masking landed',
    bad: 'the leaked value was pasted into a comment to point at the act that holds it',
    good: "as a project admin, find the act by its seq and verb and redact that act's field naming why, never printing the value",
    teaches: [
      /never by printing the value/i,
      /each field is its own call/i,
      /PERMISSION_FORBIDDEN/,
    ],
  },
];
