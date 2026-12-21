// The channel receiver's guide (ISS-2040, REQ-143 BC-4, BC-7, BC-8): how an agent answering a room
// reads its message's branch of the room's tree, looks up a precedent before it asks a person
// anything, and keeps closed points out of what it is handed. It is teaching, never a rule core
// runs for the agent: each act it names is a door the agent calls when it judges it right
// (`VISION: kernel-hard-policy-soft`; the kernel refuses only input that would lose or leak
// something), and each door's card, rendered beneath this body, holds its one worked call.

import type { CoreGuide } from './types.js';

export const CHANNEL_TREE_GUIDE: CoreGuide = {
  slug: 'channel-tree',
  audience: 'agent',
  title: 'The room’s tree: read the branch, look up a precedent, keep old context out',
  index: {
    gives: 'a room’s tree: branch, precedents, archive',
    when: 'you answer a person in a room',
  },
  summary:
    'How an agent answering a room works with its argument tree: read the message’s branch before answering and choose yourself whether to read another, look up the decisions already made before any question to a person, and archive what is closed.',
  version: 1,
  doors: [
    'POST /api/conversations/:id/tree/place',
    'POST /api/conversations/:id/tree/asks',
    'POST /api/conversations/:id/tree/asks/:askId/sent',
    'POST /api/conversations/:id/tree/asks/:askId/settle',
    'POST /api/conversations/:id/tree/decisions',
    'POST /api/conversations/:id/tree/nodes/:node/archive',
  ],
  body: `## The room's tree: read the branch, look up a precedent, keep old context out

A room keeps a tree of points: each is your own understanding of what a message meant in the
project's context, with the transcript id of the message, never its text. The tree, the asks you
hold open and the decisions that stand are what stop a person being asked twice and a decision being
flipped. You read it before you answer and write to it after; where a message belongs is your
analysis, and no rule fixes it.

### Before you answer: read the message's branch

1. \`GET /api/conversations/<room>/tree/branch?message=<the message id>\` is its main branch: the
   path from the root to the point it was placed on (\`path\`), that point's details, the asks still
   open (\`openAsks\`) and the decisions that stand (\`decisions\`). A message not yet placed answers
   \`placed: false\` with an empty path; \`GET …/tree/unplaced\` lists the ones no placement covers.
2. Read it as the person would: an open ask on the branch means they were already asked, a decision
   means it is settled and a contradicting line is theirs to retract, not yours to follow.
3. **You decide whether to read further.** \`GET …/tree/nodes\` lists the room's open points (add
   \`?scope=project\` for the project's other rooms' group points), and \`GET …/tree/branch?node=<point>\`
   reads any one of them, earlier or later than this message's. Read another branch where the message
   points at it or the main branch leaves the answer open; skip it where the branch already holds
   what you need. Nothing in code picks the branch for you.
4. After you handled the message, place it (\`POST …/tree/place\`): open, attach, update or close a
   point, in your own words, exact identifiers, amounts and names in \`fields\`. A message that needs
   no reply (an "ok", an approval) is placed too, so its handling is on the record.

### Before any question to a person: look up the precedent

A question costs a person's attention, and most of what you would ask a person has been decided.
So, before you put a choice to a person as a question, in this order:

1. **Look up.** \`GET …/tree/precedents?kind=<the kind of choice>&subject=<the case's words>&person=<who would be asked>\`
   returns the decisions that stand for this project that match, best first, each with \`matchedOn\`
   and its statement, scope and conditions. Then read \`alsoRead\` in the answer: the owner's agreed
   precedents are the project's knowledge rules \`precedent-*\`, and the cases it settles by itself
   are in \`low-impact-cases\`; search them in the person's words (a precedent in neither the ledger
   nor the rules is none).
2. **A precedent covers the case** (its scope and conditions hold here): do what it decided, and
   tell the person the result citing it ("as you decided on <date> for <subject>"); one message
   undoes it. Never widen it past its scope.
3. **None covers it, and the case is low impact and reversible:** do it on your reading of the
   person, say the assumption in the reply, and say how to undo it.
4. **Ask only about** money, credentials, an irreversible production act or direction. Reserve the
   slot first (\`POST …/tree/asks\`); a refusal naming an earlier ask means they were already asked:
   wait for that answer. Settle the ask when it is answered or dead, and record what they decided
   (\`POST …/tree/decisions\`, with a \`kind\` worded as the kind of choice) so the next lookup finds it.

### Closed points leave your prompt, and come back when you ask

A point you closed and will not touch again takes the archive marker (\`POST …/tree/nodes/<point>/archive\`
\`{ "marked": true }\`). After one idle week it leaves \`nodes\` and the branch's details, which
hold only the open and recent; \`?archived=include\` (or \`only\`) fetches them when you judge you need
an older point, and \`archivedLeftOut\` on a branch says how many it kept back. Archiving deletes
nothing and touches no decision: a decision made on an archived point still stands and still comes
back in \`decisions\` and in a precedent lookup. A point an ask still waits on is never archived.

### What you are handed, and what you fetch

What you start from for a message is bounded: its branch path, the open asks, the decisions that
stand and the precedents that match. Everything else, an earlier branch, an archived point, the
transcript behind a node, you fetch when you decide you need it. A person correcting a placement is
the cheapest fix: reparent the point (\`POST …/tree/place\`, act \`reparent\`) and go on.`,
};
