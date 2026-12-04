# integrations — one adapter per external system

Every external system core reaches goes through a port in this directory
([ADR 0006](../../../../docs/adr/0006-every-external-system-is-reached-through-one-adapter-port.md)).
A domain calls the port's typed functions; it never imports a vendor SDK, calls the global `fetch`,
or names a vendor's types. `scripts/check-provider-literals.mjs` refuses a `fetch` or a vendor SDK
import anywhere else in core, by file and line, and lists the named exceptions it allows.

A **project-bound** port is reached through `./registry.ts`, with its credential in the vault and its
binding per project. A **deployment-bound** port reads the environment and exports plain functions.
A domain imports a port's **index.ts**, never a file behind it.

**An adapter imports no domain, kernel or read model** (pattern v2, BC-22). It speaks its vendor's
protocol and nothing else:

- What a vendor delivers is reported, not acted on. `handleInbound` returns `facts` (`./types.ts:InboundFact`),
  the webhook door (`integration-door/webhook-inbound-routes.ts`) writes them to the outbox, and the module that owns
  each effect consumes them: `source.pushed` (ecosystem, projects) and `source.reviewed` (comments).
  A merge the host reports is the projection row's own state, and no fact (ISS-822).
- What an adapter must know about Forge's own rows (a project's declared repository, the issue a branch
  names) is handed in at boot through `forge-reads.ts:provideForgeReads`, never imported.
- A write that must share a transaction with a Forge row takes the caller's writer: the merge verb
  (`source-host/merge.ts:mergeStoredChangeRequest`) is given the issue's stamp by its caller, and a
  deploy dispatch reports its targets to `OutboundDispatchInput.onDeployOutcome`, which the release's
  worker (`release-batch/deploy-worker.ts`) turns into holds and confirmations.
- A vendor connection that stays open hands what it takes in to handlers the owning slices provide at
  boot: the Rocket.Chat connection owner (`rocketchat/connection-manager.ts`) routes a room message to
  `rocketchat/room-handlers.ts:RoomHandlers`, which `assistant/chat-room/room-chat.ts` fills, or, for
  a room whose binding carries `support`, to `rocketchat/room-handlers.ts:SupportRoomHandler`, which
  `support/` fills (REQ-75). The
  chat application (conversation ports, window drain, escalation, question and comment lanes) lives
  in `assistant/chat-room/`; their deliveries settle through the kernel
  transition (`@forge/contracts/room-delivery-machine`).
- An adapter holds no HTTP route and no MCP tool. A provider's routes and tools are the integration
  door's (`../integration-door/`, one `<port>-routes.ts` or `<port>-tool.ts` each), which checks the
  caller's permission and calls the port. A change an open view must see is announced through the
  outbox (`integration.changed`, emitted by `project-config:announceIntegrationChanged`).

| Port | Directory | Vendors | Bound to |
|---|---|---|---|
| source hosting | `source-host/` over `github/`, `gitlab/`; the change request projection (`repo_pull_requests`) is the port's | GitHub, GitLab | project |
| deploy | `deploy/` (the record contract in `deploy/records.ts`, the runtime probe), `deploy/coolify/` | Coolify; a deployed app's runtime probe | project |
| error tracking | `sentry/` | Sentry | project |
| storefront | `epodsystem/`, `autoflow/` | ePodSystem, Autoflow | project |
| documents | `google/` (read-only: one scope, GET calls, no write helper) | Google Sheets | project | `integration-door/google-routes.ts`, `support/sheet-act.ts` |
| chat | `rocketchat/` (the REST and DDP clients, the connection owner, room routing, the thread registry) | Rocket.Chat | project |
| monitoring | `prometheus/` (the connection, its binding target checked against the server's readiness and the connection's ruler, the rule groups and SD targets core renders, the HTTP client, the readiness and tokens it holds per connection); Forge's doors are the `monitoring` domain's (`../monitoring/`) | Prometheus, a Mimir or Cortex ruler | project |
| support tools | `support-api/` (the tools a project grants its support session, and the one door that calls them: host grant, no redirect, credential scrubbed) | a product's own API | project |
| embedded feedback chat | `widget/` (the binding's config, its site key minted or settled on bind, its signing secret); the public door, sessions and drafts are the `widget` domain's (`../widget/`) | a client site embedding Forge's frame | project |
| LLM | `llm/`, over the AI SDK (`ai`, `@ai-sdk/openai-compatible`) behind `ChatProvider` | the model gateway: an OpenAI-compatible endpoint (LiteLLM); no provider is reached directly | deployment |
| embeddings | `llm/embeddings.ts`, over `llm/embeddings-client.ts` and the AI SDK's `embedMany` | OpenAI-compatible endpoints | deployment |
| object storage | `storage/` (`getStorage()`: `local-fs.ts` under UPLOADS_DIR, or `s3.ts` over `@aws-sdk/client-s3` under S3_PREFIX; `migrate-uploads.ts` copies the files a row references from one into the other) | any S3-compatible server | deployment |
| mail | `identity/smtp.ts` | SMTP | deployment |
| identity | `./identity/` | GitHub OAuth, Google, generic OIDC | deployment |
| paired runner box, pinned downloads | `github/published-releases/` | GitHub releases | deployment |
| peer Forge | `peer-forge/` (a client with a timeout that answers refusals by code, never follows a redirect, scrubs the token) | another Forge instance's REST API: forge-beta, for the `beta_port` schedule (ISS-923) | project: its base URL and token are the schedule project's secrets, handed in by the caller |

A caller either imports the port's index or reaches the port through its own module's `<module>/ports.ts`,
filled at boot (`../execution-ports.ts`, `../work-ports.ts`), so a port's callers are found by
searching for its directory and its exports, not read from a list here.

The LLM and embedding ports gate every text through `lib/data-egress.ts:egressScoped` inside the
adapter: their functions take an `EgressScope`, so no caller can send content without naming the
surface it belongs to.

**Adding a system:** name the port by its role, not the vendor; put the vendor under it (or beside
an existing port that already serves the role); add a row here. A project-bound vendor also
registers in `packages/core/src/integration-registry.ts`.
