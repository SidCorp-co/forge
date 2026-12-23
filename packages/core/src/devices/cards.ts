// The capability cards of the device doors a master reaches through forge-runner verbs on its box
// (ISS-1251), beside their routes (`pool-routes.ts`, `run-session-routes.ts`), keyed by the door as
// the published contract lists it and built into the door catalog by `mcp/rest-cards.ts`. The box's
// own heartbeat, pool and session doors are its daemon's, called by no model, and carry no card.
// Written from the verbs' own accounts (`forge-runner question`, `run declare`, ISS-1210, ISS-1245).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

const PROJECT = 'd1bb4907-74d9-4228-85ff-76121523af7d';

export const DEVICE_REST_CARDS = {
  'POST /api/devices/me/questions': {
    purpose: 'Asks a person a question from the box, with the options and the one you recommend.',
    situations: [
      {
        when: 'you need a person’s decision that no issue carries',
        do: 'ask with `forge-runner question ask`, its options and your recommended one',
      },
    ],
    practice: [
      'The verb fails loudly: a refused ask is never reported as asked.',
      'A question carried by an issue is its park instead (issues/<id>/transition, needs_info).',
    ],
    example: {
      id: 'q-reorder-prices',
      projectId: PROJECT,
      prompt: 'Does a reorder keep the original prices?',
      answerShape: 'choice',
      options: [
        {
          id: 'today',
          label: 'Today’s prices',
          authority: 'writer',
          bindsTo: 'project',
          executedBy: 'agent',
        },
        {
          id: 'original',
          label: 'Original prices',
          authority: 'writer',
          bindsTo: 'project',
          executedBy: 'agent',
        },
      ],
      recommendedOptionId: 'today',
    },
    // ISS-1210: no verb asked, so masters believed a person was asked when nobody had been
    redFlag:
      'Telling the owner in a pane or a comment and treating that as asked: only this records the ask.',
    family: 'issue-order',
    audience: ['master'],
    scenarios: ['a person believed asked when nobody had been: ISS-1210'],
  },
  'POST /api/devices/me/run-sessions': {
    purpose: 'Declares a run a master starts in its own tree, so its slot and lease are held.',
    situations: [
      {
        when: 'you start a builder or judge run on this box',
        do: 'declare it with `forge-runner run declare`, its issues, its role and a `--name` in plain words, then brief it',
      },
    ],
    practice: ['Only an upgraded runner binds the declared run; an old one never does.'],
    example: {
      runId: 'b0f3c2a1-5d4e-4f6a-8b7c-9d0e1f2a3b4c',
      projectId: PROJECT,
      name: 'ISS-1251',
      runName: 'A capability card on every door',
      issueKeys: ['ISS-1251'],
    },
    // memory direct-mode-run-declare: a run not declared on an old runner had its tree reaped
    redFlag: 'Starting a builder without declaring its run: its tree and lease are nobody’s.',
    family: 'issue-work',
    audience: ['master'],
    scenarios: ['a master’s batch tree reaped by a run it declared over it: ISS-1016 (FB-522)'],
  },
  'POST /api/devices/me/run-sessions/:sessionId/close': {
    purpose: 'Says a declared run is finished or never started, releasing its slot.',
    situations: [
      {
        when: 'a run you declared has reported, or will not start',
        do: 'close it with `forge-runner run close`, saying how it ended',
      },
    ],
    practice: ['A judge run’s reads end at its close.'],
    example: {
      outcome: 'ended',
      detail: 'The builder reported its commits; the master folds them.',
    },
    // workspace-hygiene: a run left open holds its slot, its lease and its tree
    redFlag: 'Leaving a finished run open, so its slot and its tree stay held.',
    family: 'issue-work',
    audience: ['master'],
    scenarios: ['a declared run closed once it reported: ISS-1016 (FB-522)'],
  },
  'PUT /api/projects/:id/machine-holds': {
    purpose:
      'Holds a runner box for this project until a time you name, with the reason others read.',
    situations: [
      {
        when: 'a judging or a measurement needs a runner box to itself for a while',
        do: 'read who holds it first, then put the hold with its reason and the shortest end time that covers the work',
      },
    ],
    practice: [
      'A hold refuses no run: others read it and wait or take another box, so its reason and end time must say enough.',
      'It ends at its end time by itself; delete it sooner when the work is done.',
    ],
    example: {
      deviceId: 'b0f3c2a1-5d4e-4f6a-8b7c-9d0e1f2a3b4c',
      reason: 'Judging the release on this box; no builds until it ends',
      until: '2027-01-05T10:00:00Z',
    },
    redFlag:
      'Asking other masters in a room to keep a box quiet: only a hold is read by every run.',
    family: 'issue-work',
    audience: ['master'],
    scenarios: ['a box held for a judging through the door, not by word of mouth: ISS-1995'],
  },
  'DELETE /api/projects/:id/machine-holds/:deviceId': {
    purpose: 'Frees a runner box this project holds before its end time.',
    situations: [
      {
        when: 'the work you held a runner box for is done and its end time is still ahead',
        do: 'delete the hold, so the runs waiting on the box go on now',
      },
    ],
    practice: ['It frees your own project’s hold only; `released` says whether one stood.'],
    example: {},
    redFlag:
      'Leaving a hold to run out after its work ended, so other projects wait on an idle box.',
    family: 'issue-work',
    audience: ['master'],
    scenarios: ['a box freed as soon as the judging that held it ended: ISS-1995'],
  },
} satisfies Record<string, CapabilityCardBody>;
