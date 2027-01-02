// Cards of the room-ledger doors in `master-ledger-routes.ts` (ISS-2288, from ISS-2121 and ISS-2236 / FB-1355).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const MASTER_LEDGER_REST_CARDS = {
  'GET /api/projects/:id/support/master-posts/threads/:thread/images': {
    purpose:
      'Opens a picture a member posted in a thread of a room your project’s master reaches, fetched by Forge from the chat server.',
    situations: [
      {
        when: 'the thread read shows `images` on a member’s message',
        do: 'call the `read` it names beside each picture: `?rid=<room>&message=<message id>&n=<n>`, n counting that message’s pictures from 1',
        watch:
          'a message holding other files and no picture is refused naming each file, the read that opens it and the carry call that stores it on an item',
      },
    ],
    practice: [
      'support.image serves the room’s own session; this is the master’s read of the same picture.',
    ],
    example: {},
    // FB-1774: a master that tried support.image and the card page first found no way to this read
    redFlag: 'Asking a member to describe a screenshot this read opens.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['a master looked for a member’s picture at the session’s door (FB-1774)'],
  },
  'POST /api/projects/:id/support/master-promises/:promise': {
    purpose:
      'Hands a promise on, makes it wait on what Forge reads, puts it later, or releases it, posting nothing in the room.',
    situations: [
      {
        when: 'your owed line lists a promise another project made or must keep (its thread, its matter)',
        do: 'move it with `to` (that project’s slug) and a `reason`: it leaves your line and comes due on that project’s',
        watch:
          'only the project a promise is charged to moves it: another’s is refused SUPPORT_PROMISE_NOT_YOURS naming whose it is, a `to` outside your organisation SUPPORT_PROMISE_TARGET_UNKNOWN, one already kept or released SUPPORT_PROMISE_CLOSED',
      },
      {
        when: 'it waits on somebody else’s act (an issue to close or ship, a merge only the owner makes, a release, a person’s answer)',
        do: 'give `waitsOn` in a hold’s words (`issue <key> closed`, `issue <key> live` once a release records it, `merge request <number> merged`, `branch <name> moves from <commit>`, `question <id> answered`, `case <id> due`, `variable <KEY> set` (or `set in <environment>`), `secret <scope>/<name> stored`, a release by its version, joined with `or`) and a `reason`: it is not due until that happens, and you are woken when it does',
        watch:
          'words naming nothing Forge reads are refused SUPPORT_PROMISE_WAIT_UNREAD with the forms, an unread `or` part is taken and warned SUPPORT_PROMISE_WAIT_PART_UNREAD, an issue key your project does not hold SUPPORT_PROMISE_WAIT_ISSUE_UNKNOWN; `to` with `waitsOn` SUPPORT_PROMISE_MOVE_ONE; where Forge cannot reach the repository the brief says so, and it comes due by its time alone',
      },
      {
        when: 'it is not yet yours to do (a person’s merge, another project’s release) and should come back later',
        do: 'put it later: `until` (an ISO time) and a `reason`, with `waitsOn` where Forge reads what it waits on; it leaves your due line and is raised again at that time with what it waits on',
        watch:
          'a time already past or more than 30 days off is refused SUPPORT_PROMISE_UNTIL_INVALID; `until` with `to` SUPPORT_PROMISE_MOVE_ONE',
      },
      {
        when: 'nobody owes it any more (the person withdrew the ask, or it was done and said in the thread without naming the promise)',
        do: 'release it: leave `to` out and say why in `reason`; the release is kept on the promise with who and when',
      },
    ],
    practice: [
      'Keep a promise you can do: post its result naming it in `closes`. Move or release only what is not yours to keep, or no longer owed.',
      'A promise to tell a person when an issue ships waits on `issue <key> live`: it comes due the moment the release records it, not days later at its time.',
      'Read one promise wherever it went, open, kept or released, with each move: `GET /api/projects/:id/support/master-promises/:promise`, from any project it was charged to; a run or judge reading the project reads it too, with no master seat.',
    ],
    example: {
      to: 'gwork',
      reason: 'the apply:true check is the gwork contract, made in its thread',
    },
    redFlag:
      'Carrying a promise for another project’s matter pass after pass, or posting in a room only to clear one.',
    family: 'rooms',
    audience: ['master'],
    scenarios: [
      'a promise made for gwork’s thread charged to forge, which could not move it (ISS-2121)',
      'a promise to tell a person when ISS-323 was live, due at its time five days after it shipped (FB-1739)',
    ],
  },
  'POST /api/projects/:id/support/master-settles': {
    purpose:
      'Settles owed messages of your project in one thread that were already answered there, naming the answering message and why, with no post.',
    situations: [
      {
        when: 'a message your owed line lists was already answered later in its thread (another agent of the room, a person, your own earlier post that did not name it)',
        do: 'settle it: `rid`, `thread`, `messages` (the owed ids), `answer` (the chat message id of the post that answered them) and `reason`; the answer lists what it settled and what is still owed in the thread',
        watch:
          'a message not owed to your project in that thread (another project’s, one placed on no project, one already settled) is refused SUPPORT_MASTER_SETTLE_NOT_OWED, an `answer` the thread’s record does not hold SUPPORT_MASTER_SETTLE_ANSWER_UNKNOWN, and nothing is settled',
      },
      {
        when: 'your owed list names a wait on the owner put into his thread as facts, and your post or another project’s already put it to him in another room or thread, which the wait’s own record (its question, or a decision on its issue) cites by chat message id',
        do: 'settle it the same way with `answer` that cited message id; nothing is posted and the owner is not asked again',
        watch:
          'a cited message Forge does not hold as a project’s post, or a post the wait’s record does not cite, is refused SUPPORT_MASTER_SETTLE_ANSWER_UNKNOWN naming why; an ask Forge never saw is recorded on the issue instead',
      },
      {
        when: 'your owed list names a check notice core recorded (thread `check:<name>:<firing>`) whose content your own post already told, in any thread of the room',
        do: 'settle it the same way with that `thread` as the list names it and `answer` the chat message id of your post that told it, whichever thread it is in; nothing is posted again',
        watch:
          'a check notice of another project is refused SUPPORT_MASTER_SETTLE_NOT_OWED, as any message not yours',
      },
      {
        when: 'your pass line names a message that broke the reaction rule, or says a result may still be owed',
        do: 'read your owed list, `GET /api/projects/:id/support/master-owed?rid=<room>&thread=<thread>`: it lists every message now owed to your project; one not on it needs none from you, so post nothing for it',
      },
      {
        when: 'a hold you carry waits on a person in a thread',
        do: 'read the thread first (`GET …/master-posts/threads/:thread?rid=`): nothing owed is not “no answer yet”, and their answer may already stand there',
      },
      {
        when: 'a message still needs words from you (nobody answered it, or the answer left something of yours open)',
        do: 'post the answer with master-posts naming it in `answers`; a settle is never a way to skip one',
      },
    ],
    practice: [
      'Read the thread first (`GET …/master-posts/threads/:thread`): settle only what a message in it answered, and name that post’s `message` as `answer`; one shown `message: null` holds no id to name.',
      'The settle shows on the thread’s record (`GET …/master-settles?rid=&thread=`) with who settled it and why; a person who disagrees reopens it and the message is owed to you again.',
    ],
    example: {
      rid: 'GENERAL',
      thread: 'q7XkP2mN9aB4cD8e',
      messages: ['5b0e8c2a-1f4d-4a7e-9c3b-6d2e8f1a0b4c'],
      answer: 'Zr4TfP9mQe2LkW7sX',
      reason: 'roto answered it in the thread at 10:42 with the release check',
    },
    redFlag:
      'Posting in a users’ room only to clear messages someone already answered, or settling a message nobody answered.',
    family: 'rooms',
    audience: ['master'],
    scenarios: [
      '51 owed messages in #sidchat-ai already answered, settled only by posting (FB-1355)',
      'two late-reaction messages read as owed a result, though neither was (FB-1639)',
      'an owner wait asked in Forge-Dev, outside his thread, refused as unknown when settled by that post (FB-1762)',
    ],
  },
} satisfies Record<string, CapabilityCardBody>;
