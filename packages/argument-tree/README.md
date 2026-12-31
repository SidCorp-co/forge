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

## Run it outside Forge

Each Forge release carries the toolset as one ES module holding everything it needs, named by the
release's version (`pnpm --filter @forge/argument-tree build` writes `dist/argument-tree-<version>.mjs`
and its `.sha256`). A Forge serves its own release's file:

```sh
curl -s https://<forge>/api/argument-tree        # { version, file, path, sha256, sha256Path }
curl -sO https://<forge>/api/argument-tree/argument-tree-<version>.mjs
sha256sum argument-tree-<version>.mjs            # compare with `sha256`
node -e "const t = await import('./argument-tree-<version>.mjs'); /* t.createLocalSink, t.createToolset */" --input-type=module
```

Plain Node ≥ 22.13, no checkout, no install, no build.

## Doors

`analyse` · `place` · `ask` · `sent` · `settle` · `decision` · `branch` · `precedents` · `nodes` ·
`asks` · `decisions` · `unplaced` · `archive`. A body of another shape is refused
`SUPPORT_REFUSED` at `/body/<path>`; every other refusal is core's `TREE_*` code
(`@forge/contracts/conversation-tree`). A room that does not exist is refused `TREE_ROOM_UNKNOWN` at
`/conversation` at every door, by both sinks and by Forge's `/api/conversations/:id/tree/*`
(`treeRoomUnknown`). `incident` and `answer` of core's `support.tree` belong to a
Forge room and are not doors here; message ids are transcript ids (a chat id is resolved by the
room-bound door in core only).

`analyse` reads a message by its words, English and Vietnamese, and names the kinds it means: `secret`
(by shape or a label such as `password:` or `mật khẩu là`; the value is never returned), `ruling` (it states
a decision, or covers a standing decision's subject), `question` (a question mark or an asking word),
`follow-up` (it continues an earlier point, or sits under one), `routing-hint` (it names who or where it
goes, or its words cover open points). The cue each fired on is in `signals.cues`. The cues are lexical
(`src/meaning.ts`) and a pure function of the text, so every sink answers alike; a meaning the words do not
carry stays the agent's reading.

## Wiring the Postgres sink

`PostgresTreeService` takes core's functions as they are. Core gathers them in
`packages/core/src/conversations/argument-tree-service.ts` (`argumentTreeService`), so
`createPostgresSink(argumentTreeService)` is the whole configuration.

## Tests

`tests/contract.ts` is the ONE contract suite, `runContract(name, factory)`. Every expectation is a
literal or a shared file in `tests/expected/` (ids normalised to order of first appearance), so a sink
that answers differently fails by name. It runs against the local sink (`tests/local-sink.test.ts`) and
against the Postgres adapter over an in-memory fake of core's service (`tests/postgres-sink.test.ts`).
The fake proves the adapter's binding only; core's real functions run the same suite on a throwaway
Postgres in `packages/core/tests/integration/argument-tree-postgres-sink.test.ts`. `tests/local-sink.test.ts`
also runs it over the release file alone, built and copied into an empty folder outside any checkout.

`src/rules.ts` is a copy of core's pure `packages/core/src/conversations/tree-rules.ts`; `tests/rules-parity.test.ts` fails if either
changes alone. Core should re-export this file and drop its own.
