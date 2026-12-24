# @forge/argument-tree

The argument tree's toolset behind ONE storage port (ISS-2141, REQ-144). An agent analyses a message,
places it on the tree by meaning, reads its context back, and records decisions and asks. Where the
data lives is configuration: **Forge's Postgres** or a **local SQLite file** on the agent's own box.
The doors, inputs, answers and refusals are the same on both.

## Configure the sink

```ts
import { createLocalSink, createPostgresSink, createToolset } from '@forge/argument-tree';

// a local store on the agent's own box
const sink = createLocalSink({ path: '/home/me/.agent/tree.sqlite', isProjectAdmin: (user, project) => false });
sink.addRoom({ id, shape: 'group', adapter: 'rocketchat', scope: [projectId] });
sink.addPerson({ conversation: id, participantId, userId, externalKey: null, label: 'Ann' });
sink.addMessage({ id, conversation: id, seq: 1, role: 'user', content: '…', authorUserId: userId });

// or Forge's database: core's own tree functions, handed in
const sink = createPostgresSink(coreTreeService);

const tools = createToolset(sink);
await tools.call({ conversation: id, actor: 'agent' }, { door: 'place', payload: { message, acts: [...] } });
```

The local sink is `node:sqlite` (ships with Node ≥ 22.13; Node prints its experimental notice): no
dependency was added, and no native build runs on the agent's box. One table of JSON documents keeps
the file small; every door runs in one `BEGIN IMMEDIATE` transaction, all or none.
The host admits rooms, people and messages (`addRoom`, `addPerson`, `addMessage`): they are Forge's
conversation tables on the Postgres sink and the host's own on the local one.

## Doors

`analyse` · `place` · `ask` · `sent` · `settle` · `decision` · `branch` · `precedents` · `nodes` ·
`asks` · `decisions` · `unplaced` · `archive`. A body of another shape is refused
`SUPPORT_REFUSED` at `/body/<path>`; every other refusal is core's `TREE_*` code
(`@forge/contracts/conversation-tree`). `incident` and `answer` of core's `support.tree` belong to a
Forge room and are not doors here; message ids are transcript ids (a chat id is resolved by the
room-bound door in core only).

`analyse` reports signals the tree can check — `secret` (by shape; the value is never returned),
`question`, `follow-up` (already under a point, or an open ask waits on its branch), `ruling` (its words
cover a standing decision's subject), `routing-hint` (its words cover open points). What a message
means beyond that stays the agent's reading.

## Wiring the Postgres sink (a follow-up in core)

`PostgresTreeService` takes core's functions as they are: `placeMessage` (conversations/tree-service.ts),
`reserveAsk`, `markAskSent`, `settleAsk`, `recordDecision`, `markArchive` (tree-ledgers.ts),
`readNodes`, `readOpenAsks`, `readEffectiveDecisions`, `readUnplaced`, `readBranch`, `readPrecedents`
(tree-read.ts) and `channelOf(db, id)` (tree-shared.ts), all under `packages/core/src/conversations/`. A core file that builds the service object is the follow-up.

## Tests

`tests/contract.ts` is the ONE contract suite, `runContract(name, factory)`. Every expectation is a
literal or a shared file in `tests/expected/` (ids normalised to order of first appearance), so a sink
that answers differently fails by name. It runs against the local sink (`tests/local-sink.test.ts`) and
against the Postgres adapter over an in-memory fake of core's service (`tests/postgres-sink.test.ts`).
The fake proves the adapter's binding, not core's Drizzle code: **run `runContract` against core's real
service on a real Postgres** (the conversation-tree integration world) as the integrator or CI step.

`src/rules.ts` is a copy of core's pure `packages/core/src/conversations/tree-rules.ts`; `tests/rules-parity.test.ts` fails if either
changes alone. Core should re-export this file and drop its own.
