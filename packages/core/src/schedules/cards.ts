// The capability cards of the schedule doors a master calls over REST (ISS-1251), beside their routes
// (`routes.ts`), keyed by the door as the published contract lists it and built into the door catalog
// by `mcp/rest-cards.ts`. Written from the script-schedules guide and the schedules masters turned on
// and ran on forge.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

const PROJECT = '0b8e6f4a-2c1d-4e3f-9a5b-7c6d8e9f0a1b';

const ADMIN_HOLDERS = 'held by the admin role, a grant naming it, or an org owner or admin';

export const SCHEDULE_REST_CARDS = {
  'POST /api/schedules': {
    purpose:
      'Turns on a recurring job for a project: a script, a prompt session or a report, on a cron.',
    situations: [
      {
        when: 'a business read no standard tool does must run on a clock (orders stuck past their window)',
        do: 'create a script schedule, declaring each read-only ops call it makes: outside strict the project’s master creates a script schedule; under strict it needs project.admin; naming project secrets in ops.secrets, which every ops.calls does, needs project.admin',
      },
      {
        when: 'a project wants a daily or weekly summary of how it stands',
        do: `ask a holder of project.admin to create a status_report or prompt schedule on the cron it asks for (${ADMIN_HOLDERS}): status_report, prompt, daily_review, cleanup and every other kind need project.admin. In a room, the owner's yes is made as his with support.owner_forge_act { act: schedule.create }`,
      },
      {
        when: 'a prompt schedule would only re-read the same state on most runs',
        do: 'give it a script that returns { wake: true, why } on a change and { wake: false } otherwise, so no session starts on nothing (guide script-schedules)',
      },
    ],
    practice: [
      'A daily_review or cleanup schedule takes the same gate script: { wake: false } ends the fire skipped (no-change) with the read on record. Every ops call is declared read-only; anything that can write is refused at save.',
      'A script files a breach only when the previous firing saw it too, under a stable signalKey; one that could not read what it watches returns { blind: true, why }: the fire ends failed, never success, as do all-failed ops calls, and it counts toward the fail streak.',
      'A watch, script or prompt, reads the check’s latest firings and the closed issues naming it before it proposes work: guide script-schedules, rule 3.',
    ],
    example: {
      projectId: PROJECT,
      name: 'Orders stuck past their window',
      cron: '*/15 * * * *',
      kind: 'script',
      script: 'const r = await ctx.forge.get("/api/version"); ctx.log(r.status);',
    },
    // buy-before-build (forge ISS-1225): production monitoring hand-rolled as watch scripts
    redFlag:
      'Writing up, latency, error or disk monitoring as a script: that is the Prometheus integration’s.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['monitoring written as a watch script: ISS-1225'],
  },
  'POST /api/schedules/runs/:fire/record': {
    purpose:
      'Ends a scheduled agent run: its delta, conclusion, action taken with evidence, and what comes next.',
    situations: [
      {
        when: 'your brief names a scheduled run (fire id) and your turn is about to end',
        do: 'post the record once: what changed, what you concluded, what you did with its evidence or why nothing and what would make action due, and what happens next, by whom and when',
      },
    ],
    practice: [
      'Reading or reporting status is not an action: taken is true only for a change you made, with its id, sha or message in evidence.',
      'A run that ends with no record is flagged to the schedule’s owner; three runs in a row with no action stretch its interval.',
      'A run that could not do its job at all (a read refused, a door closed) posts couldNotAct: true, taken false, said giving what stopped it: it ends failed and counts toward no stretch. Do not file it as a run that found nothing to do.',
    ],
    example: {
      delta: 'Two orders newly stuck past their window since the last run.',
      conclusion: 'Both are the same import failure, not two.',
      action: { taken: true, said: 'Filed the import failure once.', evidence: 'ISS-2101' },
      next: {
        what: 'Read the import after its next batch',
        who: 'this schedule',
        when: 'next run',
      },
    },
    redFlag:
      'Ending a run with a status printout and no record, or taken: true with nothing behind it.',
    family: 'setup',
    audience: ['run'],
    scenarios: ['a scheduled run ending on a status printout with no record: ISS-2047'],
  },
  'PUT /api/schedules/:id': {
    purpose:
      'Changes a schedule whole: its cron, its script or prompt, its declared calls, on or off.',
    situations: [
      {
        when: 'a schedule’s check, threshold or cron must change, or it should stop for now',
        do: 'put it with the change, or enabled false to stop it without losing its state',
      },
    ],
    practice: [
      'A declaration that stops reading fails each firing by name before the script runs.',
      'You change the schedules you own, and turning it into another kind asks what creating that kind asks.',
      `Changing a schedule another account owns, one an admin created for you among them, needs project.admin, ${ADMIN_HOLDERS}; the save takes it over.`,
    ],
    example: { enabled: false },
    redFlag: 'Deleting a schedule to pause it, losing its state, where enabled false stops it.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a schedule paused with enabled false, its state kept'],
  },
  'POST /api/schedules/:id/run': {
    purpose: 'Fires a schedule once now, outside its cron, and records the fire like any other.',
    situations: [
      {
        when: 'you just turned a schedule on or changed it',
        do: 'run it once and read its fire: every call answered, nothing filed',
      },
      {
        when: 'you planted a breach to prove a script files it',
        do: 'run it twice: the second firing files one item, a third joins nothing new; then put the threshold back',
      },
    ],
    practice: [
      'Read the fire’s record, not the answer: GET …/automation/fires/:fireId keeps every call and filing; GET …/automation/fires?scheduleId= lists the schedule’s last fires newest first, each with status, disposition and record.',
    ],
    example: {},
    redFlag: 'Leaving a planted breach in place after the run that proved it filed.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a schedule turned on and run once to read its fire'],
  },
} satisfies Record<string, CapabilityCardBody>;
