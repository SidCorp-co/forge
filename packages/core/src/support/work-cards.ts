// The capability cards of the acts a room agent does the work by (ISS-1251): diagnosing, proposing
// and filing with a person's consent, reading the tracker and production, and making the owner's
// Forge acts as him. Beside `room-cards.ts`; `act-cards.ts` declares both on forge_support. Written
// from the room actions of 01/11-15/11 (208 records filed, 209 agreements cited, 230 diagnoses, 28
// check results) and the issues their misuses were filed as.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';
import { UNRECORDED_STATE_SITUATION } from './store-track-cards.js';

const THREAD = 'w2NZNL75fXT83G3WB';
const MESSAGE = 'pX4cQe9TnB2wLs7Rk';

export const WORK_ACT_CARDS = {
  run: {
    purpose:
      'Runs a diagnose check this room grants and hands you what came back; the thread is shown nothing.',
    situations: [
      {
        when: 'something is reported broken',
        do: 'diagnose it with support.run on a check support.tools lists before you say what it is; a diagnose posts nothing',
      },
    ],
    practice: [
      'Say only what the check confirmed; name what you could not check as unchecked, never as a guess.',
      'Each check is recorded on its action, so your answer is the only post the asker sees.',
    ],
    example: { thread: THREAD, tool: 'runs_list', args: { status: 'failed' } },
    redFlag:
      'Saying what is wrong before a check confirmed it, or giving what you could not check as a guess.',
    family: 'room.diagnose',
    audience: ['bot'],
    scenarios: ['a cause stated before any check: “this is a defect to be fixed”'],
  },
  read: {
    purpose:
      'Runs a production read the room’s grant declares, by name and parameters; you get what it printed, scrubbed.',
    situations: [
      {
        when: 'a problem needs production logs or data to find its cause',
        do: 'run a read your brief lists with support.read { name, args, thread }, naming the thread it answers or the check it serves',
      },
    ],
    practice: [
      'Pick from the reads your brief lists: an undeclared read is refused SUPPORT_READ_UNDECLARED, an argument outside its pattern SUPPORT_READ_ARGS.',
      'Tell the person what you found in their terms; how you looked (a read, a check, a checkout) and anything noted on the project’s side (a debt item, a record) are not said to them.',
    ],
    example: { name: 'orders-by-code', args: { code: 'RIV-68493' }, thread: THREAD },
    // ISS-1243 item 11: the adminhub bot said it could not read Catalog's logs or data (13/11 02:43),
    // though catalog-api is a project it follows
    redFlag:
      'Telling a thread you cannot read logs or data before trying the reads your brief lists.',
    family: 'room.diagnose',
    audience: ['bot'],
    scenarios: ['Catalog’s logs said unreadable though catalog-api is a followed project'],
  },
  propose_fix: {
    purpose:
      'Proposes a fix this room grants for the person who asked; it runs only once they agree in their own words.',
    situations: [
      {
        when: 'a fix the room grants would solve what someone reported',
        do: 'support.propose_fix { thread, tool, args, asker } naming them (`from.id`), ask them in your own words, and cite their answer with support.agree',
      },
    ],
    practice: ['Nothing runs and nothing is posted until agree cites their answer.'],
    example: {
      thread: THREAD,
      tool: 'order_resync',
      args: { order: 'RIV-68493' },
      asker: 'Yt8kWq3NcRe5HmP2v',
    },
    redFlag:
      'Telling the thread a fix is done, or on its way, before the asker’s own yes is cited with support.agree.',
    family: 'room.diagnose',
    audience: ['bot'],
    scenarios: ['a decider asked to say ok before her own request was filed: ISS-1229'],
  },
  record: {
    purpose:
      'Proposes filing work as Feedback on the project that owns it; the asker’s own request is their agreement.',
    situations: [
      {
        when: 'work is a change to make (a defect, a feature or a request)',
        do: "support.record on the project that owns it, citing the asker's own request with support.agree; post its result once you are told it, never before",
      },
      {
        when: 'a change is asked for and you hold the tool for it',
        do: 'first read, this turn, that it can, may and need be made (what no read reached is said as not confirmed), then make the act yourself and tell its result; record it only where no tool you hold reaches it, never tell the asker to do it',
      },
      {
        when: 'you lack a tool, a read, a fact or an ability',
        do: 'record it as a request with support.record { kind: request, project } for the project that owns it, and acknowledge the asker’s message with support.react; the one message comes with the result, never that it was handed, passed or given to anyone',
      },
    ],
    practice: [
      'Name the owning project as `project`: without it the item lands in your home project and the owning project never sees it.',
      'A code change is only recorded, with what you checked and saw; never tell the asker it was handed, passed or given to anyone. Never post progress or a date; once told the result, tell the asker yourself in that thread: what was fixed, where it runs, check again.',
      'Attach only the pictures that are evidence, by pictures [{ message, n }], each one you read with support.image; leave out any showing a secret, a password or a key.',
    ],
    example: {
      thread: THREAD,
      kind: 'defect',
      title: 'Order export drops the size column',
      summary: 'Exports since 14/11 carry no size column; seen on order RIV-68493.',
      project: 'adminhub-api',
    },
    // ISS-1229 and ISS-1243 item 17: AdminHub-Support asked the feature decider and the owner to say
    // "ok" before filing what their own request asked for, 11 times in 03/11-15/11
    redFlag:
      'Asking the asker to say ok before filing what their own request asked for: cite that request with support.agree at once.',
    family: 'room.consent',
    audience: ['bot'],
    scenarios: ['the feature decider asked to reply “ok” before her own request is filed'],
  },
  agree: {
    purpose:
      'Cites a person’s own message as their answer to a proposal, so Forge runs or files it and tells you what came of it.',
    situations: [
      {
        when: 'a change would run (support.propose_fix, a build, a deploy, a command) or a record waits on its asker',
        do: "propose it, and cite the person's plain yes, or the asker's own request, with support.agree { thread, proposal, message }; never claim it ran until agree says so",
      },
      {
        when: 'the person said no',
        do: 'support.agree with decision decline, citing their message, and tell them it will not run',
      },
    ],
    practice: [
      'Any words of their own agree; never ask anyone to type a set word.',
      'A refusal names why and the proposal stands: once that is put right, cite the same answer again.',
    ],
    example: { thread: THREAD, proposal: 'K7QX2M', message: MESSAGE },
    // ISS-1000 and ISS-1243 item 17: a named decider's own request was refused as agreement, so the
    // bot asked her to say ok again
    redFlag:
      'Asking the owner or a named decider to agree to what they asked for themselves: their own request is the agreement.',
    family: 'room.consent',
    audience: ['bot'],
    scenarios: ['a decider’s own request refused as agreement: SUPPORT_AGREEMENT_BEFORE_PROPOSAL'],
  },
  check_result: {
    purpose:
      'Answers a scheduled check with one finding or nothing, posted in the report thread; a morning reminder’s posts in its project’s technical channel.',
    situations: [
      {
        when: 'you are handed a scheduled check (its thread is the check)',
        do: 'support.check_result { check, finding }: one finding in your words, or null when nothing needs saying',
      },
      {
        when: 'a morning reminder marks an owner as not in its thread',
        do: 'support.check_result { check, finding, direct: [{ to, text }] }: a direct message to each owner marked outside, in your words, where they read; leave them out of the thread post',
      },
    ],
    practice: [
      'One result per check; it never posts at the top level.',
      'Publish once, with its content: the first result is the only one, so never send a placeholder to fill in later.',
      'Answering for your project in a room it voices, you may say a missing permission there; elsewhere hand the need to `POST /api/projects/:id/support/technical-needs`, never support.technical.',
    ],
    example: {
      check: 'check:stock-sync:2026-11-16',
      finding: 'The 06:00 stock sync left 12 SKUs unmatched, all from the new supplier sheet.',
    },
    redFlag:
      'Posting a finding at the top level, or one result per detail: a check takes one finding, or null.',
    family: 'room.diagnose',
    audience: ['bot'],
    scenarios: ['a morning check with nothing to say answered null'],
  },
  releases: {
    purpose:
      'Reads a project’s releases: what each holds, where it is live, and what a draft waits for and the approval it owes.',
    situations: [
      {
        when: 'you would say done, fixed, live or released',
        do: 'say it only once it is live (support.releases, support.deployment) and each thing asked works (a look, read or run this turn; a release as shipped is neither); an act only asked for is said as asked, never running; name each not done or not confirmed',
      },
      {
        when: 'someone asks why a release has not shipped',
        do: "read support.releases' `holds` for what the release waits for; tell the person only live, not live yet, or when, never a wait time or a count of issues or criteria, and in a users' room a reaction until that outcome, and one line of what is known where they ask",
      },
      UNRECORDED_STATE_SITUATION,
    ],
    practice: [
      'A deploy or change asked for is answered only after a read this turn shows it can, may and need be made; what no read reached is not confirmed.',
      'Read the version for yourself; to a person say only live, not live yet, or when, never its number unless they asked which version runs. A claim of what is live with no read in the same turn is refused.',
      'A go or no a person says on a release is recorded at once with support.release_decision, never asked for again; this read gives what follows for that reply. Where you ask anyone to decide, give the options and the one you recommend, with a reason.',
    ],
    example: { project: 'adminhub-api' },
    // ISS-1123 and ISS-1189: a release said live, or said missing, from memory with no read in the
    // turn; ISS-1243: MangoTee rules told live on 12/11 were not built
    redFlag: 'Saying a release is or is not live with no release read in that turn.',
    family: 'room.live',
    audience: ['bot'],
    scenarios: ['a release said live with no release read: SUPPORT_LIVE_CLAIM_UNREAD'],
  },
  deployment: {
    purpose:
      'Reads a granted deploy target’s latest deployment: its status, when, and the revision it runs.',
    situations: [
      {
        when: 'a merge or a deploy should have reached a target your grant names',
        do: 'read support.deployment { target } and say what it reads as live or not live yet, never its revision to a room of the product’s users unless they asked which version runs',
      },
    ],
    practice: ['Name the target as your grant lists it.'],
    example: { target: '6f1c2a0e-5b7d-4c1e-9a3f-2d8e4b6c7a10' },
    redFlag: 'Saying a merge reached a target without a read of what its latest deployment runs.',
    family: 'room.live',
    audience: ['bot'],
    scenarios: ['a fix on the production branch, its deploy unread'],
  },
  project: {
    purpose:
      'Reads the project document of your project or one you follow: its source, environments and their deploy bindings.',
    situations: [
      {
        when: 'someone asks what the product runs where, or which environments it has',
        do: 'read support.project { project } and answer from it; where it does not say, hand it on in a case (support.case_say), never an answer',
      },
      {
        when: 'the owner asks to change the project document',
        do: 'change it with support.owner_forge_act { act: config.set, item: the project’s slug, set: [{ path, value }] } citing his message: core reads the document and changes only those settings; never send him to an admin or a page',
      },
      {
        when: 'a project seems to have no repository bound, or you are about to ask a person to connect one',
        do: 'read support.project { project } first: `source` names its binding, the organization’s connections covering its repository and who holds project.admin, agents first; hand the binding to the master in a case (support.case_say), and ask no person to connect what a connection already covers',
      },
    ],
    practice: [
      'Never read a box file, a key or a host for what the document holds.',
      'In a shared operations room it returns your project’s own recorded `thread` there: name it as `thread` in support.case_say, never another project’s.',
    ],
    example: { project: 'orbit' },
    // ISS-775: four OrbitInternal duties named a box file, key or production host instead of a door
    redFlag: 'Reading a box file or a production host for what the project document says.',
    family: 'room.facts',
    audience: ['bot'],
    scenarios: ['OrbitInternal duties naming a box file or production host: ISS-775'],
  },
  issues: {
    purpose:
      'Reads a project’s issues, with what a parked one waits for and from whom; one issue by key carries its description, latest notes, handoffs and attachments.',
    situations: [
      {
        when: 'someone asks how a piece of work is going',
        do: "in a users' room a person who asks for progress gets one line with what is known or what they must do, never a bare status; with no ask, no running commentary, but one waiting on blocked work and not yet told hears once what blocks it and the next step; read support.issues { project, key } to give that one outcome from its notes and handoffs, which are internal records: say what happened in your own words, never name who did it and never quote a key, sha or code; a parked issue's `waiting` says what it waits for and a person's part in it, told only where that part is theirs to act on",
      },
      {
        when: 'someone names a mockup, file or picture attached to an issue',
        do: 'read that issue with support.issues { project, key } and open its `attachments` (a page or text file carries its text) before you say you cannot reach it or that none exists; say so only of one that is not listed',
      },
      {
        when: 'someone asks whether one issue is fixed, done or live',
        do: 'read that issue with support.issues { project, key } and tell the person only live, not live yet, or when, in your own words; merged and awaiting release is not live yet, never its status or what it waits on, and in a users’ room a reaction until that outcome, and one line of what is known where they ask',
      },
      {
        when: 'someone asks you to read an item, go through it, or say what is unclear in it',
        do: 'read that issue with support.issues { project, key }: its `description` is where the item’s requirement lives, what the person wrote the ask in, so read it before you answer or ask anything; ask your questions from that text, and say so only of a description that is null; a `(cut at N characters)` mark means the rest is not in the read, so say that part is not read and do not guess it; open its `attachments` too, a mockup often sits there',
      },
    ],
    practice: ['It reads the same from any of your groups, over every project you follow.'],
    example: { project: 'epod', key: 'ISS-167' },
    redFlag:
      'Posting an issue’s status or what it waits on as progress in a users’ room before the outcome; answering from an issue’s status alone, where its notes and handoffs say what happened; repeating notes or handoffs as written, with who did it or a key, sha or code in it; telling a person an attached mockup cannot be read or does not exist without reading the issue’s `attachments`.',
    family: 'room.facts',
    audience: ['bot'],
    scenarios: ['an issue’s state told from its notes and handoffs, the latest round named'],
  },
  feedback: {
    purpose:
      'Reads a project’s feedback, newest first, each item with where it stands, or one item by its key.',
    situations: [
      {
        when: 'someone asks where a feedback item, or a report they made, stands',
        do: 'read support.feedback { project, key } and, once it has an outcome, tell them that in plain words; a reaction until then, and one line of what is known where they ask',
      },
    ],
    practice: ['A project of your reach only; one outside it is refused OPS_OUT_OF_SCOPE.'],
    example: { project: 'epod', key: 'FB-40' },
    // ISS-1243, Forge-Communicate 15/11 15:35 and 18:40: asked for ePOD's feedback, the bot said the
    // room may not read it and named a settings change that does not exist
    redFlag:
      'Telling the owner the room cannot read feedback: on 15/11 the bot said so and named a settings change that does not exist.',
    family: 'room.facts',
    audience: ['bot'],
    scenarios: ['the room told it cannot read feedback, and that nobody is on'],
  },
  link: {
    purpose:
      'Tells whether a member’s chat account is linked to a Forge account, and hands the page to give them where it is not.',
    situations: [
      {
        when: 'a member asks how to link their chat account to Forge, or what they ask you to do as them needs their account',
        do: 'support.link { thread, member } with their `from.id`, and give them the page it hands you, which they open signed in to Forge',
      },
    ],
    // REQ-90 BC-16 (ISS-1432): a decider's word needs no account, so no link is asked for it
    practice: [
      'You are told when they have linked: make the act then.',
      'Never for a decision (a release’s go, a reopen): a decider the project declares by chat identity needs no account.',
    ],
    example: { thread: THREAD, member: 'Yt8kWq3NcRe5HmP2v' },
    redFlag: 'Making the act as a member before you are told they linked.',
    family: 'room.record',
    audience: ['bot'],
    scenarios: ['the owner’s answer unrecorded: his chat account linked to no Forge account'],
  },
  release_decision: {
    purpose:
      'Records a person’s plain word on a named release, approve or return, as their own decision, citing their message.',
    situations: [
      {
        when: 'a person says go, or no with why, on a named release, in any words',
        do: 'record it at once with support.release_decision { thread, message, project, version, decision }, reading the version from their words and support.releases, then your next reply gives what follows: live, not live yet, or when, read from support.releases',
      },
    ],
    practice: [
      'Never answer with “approve it on the web”; an approval by a project admin also stands for the production deploy it plans. A deploy’s confirm still waiting after another person’s go is the owner’s act (owner_forge_act release.confirmDeploy), never a second go asked of them.',
      'Where the reply says kept, nothing decided yet: tell him alone, once, plainly, that nothing is decided yet and his go counts after the one setup step the reply names; never that the release is approved or his go counted, and never ask him to link anything or to go again.',
      'A speaker the project declares by chat identity decides it as theirs, with no account; refused SUPPORT_DECIDER_NOT_DECLARED, ask the owner once, yes or no, whether to declare them. Never ask anyone to link, invite or make an account for a decider.',
    ],
    example: {
      thread: THREAD,
      message: MESSAGE,
      project: 'adminhub-api',
      version: '0.19.0',
      decision: 'approve',
    },
    // ISS-1206: on 10/11 adminhub-api 0.19.0 asked the owner a third time after he approved it in
    // his room ("is it making more work for me, when I already approved?")
    redFlag:
      'Asking the owner or a decider again, or to click, or saying an admin must give the go, after they said go, or telling him it counted where the reply says nothing was decided: adminhub-api 0.19.0 asked him three times on 10/11.',
    family: 'room.live',
    audience: ['bot'],
    scenarios: [
      'adminhub-api 0.19.0 asked of the owner three times after he approved',
      'adminhub-api 0.27.0: the owner’s go dropped, his chat account no Forge account',
    ],
  },
  owner_forge_act: {
    purpose:
      'Makes the Forge act the owner asks for in chat (accept, approve, cut, confirm a deploy, mark merged, a setting, a rule or ruling) as him, citing his message.',
    situations: [
      {
        when: 'the owner asks you, in any words, for a Forge act, a ruling that lets a run do a production act among them, or settles one you put to him',
        do: 'make it at once with support.owner_forge_act { thread, message, project, act, item } as him; never answer with a page to open or a button to press',
      },
      {
        when: 'a project admin says a run may do a production act (set a supplier key on production), or the owner says an act on an environment that is not production may be done (a real sync for one PO on stg before a release)',
        do: 'record it as theirs with support.owner_forge_act { act: issue.rule_production for production, issue.rule for any other environment, item: the issue, ruling: { act, environment } } citing their message (his, for issue.rule: citing his message); a production ruling lets the run read that environment’s protected key (it stays protected), and an issue.rule one stands on the issue as the owner’s own word, which stands as his own word, never as your relay',
        watch:
          'issue.rule_production takes project.admin on their own account, a production-tier environment and an open issue, and is withdrawn on the issue’s page; never ask anyone to turn a key’s protection off. issue.rule takes the owner’s own message (else SUPPORT_FORGE_ACT_NOT_THE_OWNER); a production-tier environment is refused SUPPORT_RULING_ENVIRONMENT_IS_PRODUCTION',
      },
      {
        when: 'a release’s production deploy waits on a confirm, or a release reads landed (support.releases) and waits to be promoted, and the owner says go, in any words, in any kind of room',
        do: 'confirm the deploy as his with support.owner_forge_act { act: release.confirmDeploy, item: the version }; the release run carries on. Promote a landed release with { act: release.promote, item: the version } citing his own message; it then waits on the record of its deploy',
        watch:
          'confirmDeploy takes project.admin (else PERMISSION_FORBIDDEN), and a release with no deploy waiting is refused SUPPORT_CONFIRM_DEPLOY_NOT_WAITING. promote takes releases.approve and his own message; a release not landed is refused SUPPORT_RELEASE_PROMOTE_NOT_LANDED saying its state, a settled one _SETTLED, a promoted one _ALREADY: say what the door answered',
      },
      {
        when: 'the owner rules a project removed or archived, in any words',
        do: 'archive it as his with support.owner_forge_act { act: project.archive, item: the project’s own slug }; its runs stop, its questions close, its groups and deploy binding are switched off, and its repository and site are left as they are',
        watch:
          'only the owner’s own message counts (else SUPPORT_FORGE_ACT_NOT_THE_OWNER) and he must admin the organization; a live release or a deploy waiting on a confirm is refused SUPPORT_ARCHIVE_RELEASE_IN_FLIGHT or SUPPORT_ARCHIVE_DEPLOY_AWAITING_CONFIRM, nothing done; tell him what was done and what was left, and that archive is undone on its page',
      },
      {
        when: 'the owner says how his project runs, such as releasing on its own once the work is done, or says yes to a schedule (a prompt schedule, a daily review) or a change to one',
        do: 'change it with support.owner_forge_act { act: config.set, item: the project’s slug, set: [{ path: release.approval.required, value: false }] }: core reads the document itself. A schedule: { act: schedule.create, item: its name, schedule: { kind, cron, timeZone, prompt } }, or { act: schedule.change, item: its id or name, schedule: { cron?, enabled?, remove? } }; it runs under his account, and the answer names it, its kind, times and that account for your reply',
        watch:
          'each takes project.admin on his own account (else PERMISSION_FORBIDDEN) and keeps his message, quoted, with the change; the document’s own refusal comes by its name and text, nothing written, so tell him what could not change and why, in plain words from that name and text; when it is done, tell him what now holds, never a setting’s key, a revision or a message id',
      },
      {
        when: 'someone other than the owner accepts a requirement revision in the room, in any words',
        do: 'make it with support.owner_forge_act { act: requirement.accept, item } citing their message: a speaker the project declares by chat identity for accept accepts it as theirs, with no account',
        watch:
          'refused SUPPORT_DECIDER_NOT_DECLARED: ask the owner once, yes or no, whether to declare them; never ask anyone to link, invite or make an account for a decider',
      },
    ],
    practice: [
      'config.write and binding.write take the whole document with the revision you read as baseRevision. binding.write’s item is a binding this project holds, else SUPPORT_FORGE_ACT_SHAPE; its first binding is item "new", baseRevision null, a binding-v1 document with no id (role, connection, target).',
      'rule.write takes item the rule’s slug and rule { title, body, scope, recheckWhen }, an amend keeping each field left out; an organization rule’s slug amends that rule whole, never a project twin, and needs his org admin grant. Ecosystem link: membership.invite then membership.accept.',
      'An act no door makes is refused naming where it is made: tell him in one line, never that it is being done, and do the rest. A Sentry connection’s targets are one: the Integrations page sets them. A rule.write by an account without project.write is refused PERMISSION_FORBIDDEN.',
    ],
    example: {
      thread: THREAD,
      message: MESSAGE,
      project: 'epod',
      act: 'requirement.accept',
      item: 'REQ-11',
    },
    // ISS-1250, 16/11 03:15: the bot told the owner to press "Add varnish to the forge-ops deploy
    // job" to close a question it could have closed as him
    // ISS-1299, 18/11 02:46: the owner gave the ops room full rights to link ePOD; it answered
    // that it was being done, for an act it had no door to, and a raise re-asked him a minute later
    redFlag:
      'Telling the owner to press a button to settle something he just decided, or that an act is being done with no door to make it: on 18/11 the bot promised him an ecosystem link it could not make.',
    family: 'room.owner',
    audience: ['bot'],
    scenarios: [
      'a question the owner owes sent to him to click, after the work settled it',
      'the owner’s order to configure a protected production key, with no ruling to record it',
      'the owner’s word to run a real sync on staging, with no act to record it',
    ],
  },
} satisfies Partial<Record<SupportAction, CapabilityCardBody>>;
