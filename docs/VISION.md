# Forge — Vision

> **Single source of truth for intent.** README, landing, GitHub description and product messaging
> derive from §1; on contradiction, this document wins — update the others.
>
> **Intent only.** No architecture, no components, no package names, no versions, no roadmap, no
> current implementation status, no metric formulas — every one of those changes on its own clock
> and has its own home. A change of direction edits THIS doc first, then its dependents, then
> project memory.
>
> **Cite principles by name, never by number** — `VISION: state-never-lies`, not `VISION №10`.
> The numbers below are reading order and will move; the names are the identifiers and will not.

---

## 1. What Forge is

**An open-source control plane for the software lifecycle — agents and humans working one
accountable loop, on infrastructure the team controls.**

An issue enters the right pipeline, agents execute wherever automation is safe, skills and project
memory supply the context, evidence proves what happened, and the next decision reaches the
participant with the judgment and the authority to make it.

Forge does not remove humans from the loop. **It removes unnecessary human work and human
bottlenecks.**

### North star

> **A team that truly understands its projects operates N of them through agents — watching and
> deciding, not doing what agents can safely do.**

The qualifier is **understanding + engagement**, not seniority or headcount. A developer's highest
contribution is architecture, judgment, risk, complex debugging, and deciding when an agent must not
proceed — not typing every change. A business user should create issues, clarify requirements and
make product decisions without depending on a developer for each step.

**The aim:** hand a whole outcome to an agent and get it into use with the least waiting. **The
measure:** quality is read on real work by two figures together — delivery speed and release
stability. Speed bought with unstable releases is not quality, and neither is stability bought with
waiting (`measured-together-never-apart`).

### The loop

**Product → Delivery → Release → Audit → Product**

**Product leads, Delivery conforms.** The **Product** says what is worth building: requirements,
workflows and feedback — what is wanted, how it should flow, and what its users say. It is made
exact first, and where the build and the Product disagree, the Product is corrected and the build
conforms. **Delivery** builds to it fast, in batches: an issue is one verifiable outcome, a batch is
at least one whole issue, an issue is never split across releases, and a batch lands when it builds
and the app answers. Verification follows the blast radius: narrow checks sit next to the fix, wide
ones run on the integrated build at the release mark, and a change that touches shared logic,
billing, permissions or data is checked wide early. A screen is proven by its builder using it as a
person would, in a box, while building it; a unit test proves what no screen shows, and a render test
pins only a rule a person cannot see. The fix does only what bounds its own impact or proves it; cleanup that can stand alone is recorded as debt for the Audit, never done inside the fix.
An issue closes when its criteria are met in scope. **Release** puts each batch live once, and one
live judge reads its criteria on the running build; released and confirmed on the target environment
are marks on the release, never issue statuses, so "is it live" is read from the release and never
from a closed issue. A criterion the live judge finds red goes into the next batch, never into a
release of its own. **Audit** is its own job, not
the tail of delivery: after a period of running it reads what landed and how it ran — debt, defects,
logic left unsimplified, patterns that no longer fit, and real use — and what it finds returns to the
Product as the next round's items and as lessons. Build fast first; once it runs, clean the debt while
the product keeps running; then refactor and simplify.

Forge is not a pipeline engine, an agent runner, a memory store or a dashboard in isolation. **The
lifecycle makes skills and memory part of execution rather than optional context.** Evidence makes
state trustworthy. Outcomes feed the next run. The dashboard exists for **control** — see, audit,
intervene, know when a human must join. Speed is a side effect.

### The leverage

Software organizations scale by adding people because human attention is required at every stage.
Forge changes the unit economics — from **more projects → more handoffs → more people** to **more
projects → more agents → humans concentrated on judgment**. The organization does not become
humanless; it becomes **less bottlenecked by human execution and coordination**.

> **Agents decide and execute, on the record. Humans set policy.**

An agent decides and records each decision — what it chose, the options, why, and the evidence — on
the item that decision shapes: the requirement, the workflow, the design or the issue. A person is
brought in only for a decision serious enough to need one — irreversible, real money, credentials,
product direction — and the agent judges which decisions those are. A routine approval is a defect, not a safeguard:
it puts a person back in the chain this loop exists to remove. How much control a project keeps is
policy a person sets (`strict`), never the default (owner ruling, 2026-10-31). While a decision waits
on a person, the agent goes on with the part that does not depend on it.

**One agent may carry an outcome end to end**: it investigates, fixes, checks, and brings the fix to
the integration mark. An independent reviewer or specialist comes in only where the kind of work
needs one. **Authority widens by results**: when an agent reliably handles a step that used to need
supervision, that step is loosened on the data and the permission is widened.

Every product decision should strengthen the ability to operate more software with less unnecessary
human work, while preserving correctness, accountability, and trust.

---

## 2. Why

Existing tools cover slices. AI coding tools optimize individual execution. PM tools track issues
without orchestrating. Monitoring detects without remediating. Agent frameworks give building
blocks, not a trusted operating model. Humans move context, decisions and work between them by hand
— and as project count grows, that coordination becomes the bottleneck.

Forge exists to answer, continuously: what needs to happen · which pipeline handles it · can an
agent safely execute it · what context does it need · what evidence is required · does this decision
need a human · who has the authority and expertise to decide · can the lifecycle continue
automatically afterwards.

**Sequential handoffs become context-aware routing.**

```mermaid
flowchart LR
  subgraph OLD["Today — a fixed human chain"]
    direction LR
    O1[Business] --> O2[PM] --> O3[Developer] --> O4[QA] --> O5[Architect] --> O6[Business]
  end

  subgraph FORGE["Forge — one loop, routed per decision"]
    direction LR
    I[Issue] --> F(( Forge ))
    F --> A[Agent]
    F --> B[Business]
    F --> D[Developer]
    F --> R[Architect]
    A & B & D & R --> N[next decision]
    N -.-> F
  end
```

The vocabulary is older than the agents: **human task · candidate group · claim · skill-based
routing · maker-checker · escalation**. Workflow and ITSM systems have assigned work by role and
authority for years. What is new is that most of the work on the other side of the routing decision
is now done by an agent, and the same lifecycle must hold both.

---

## 3. Who

**For:** teams delivering client software · internal product and engineering teams · organizations
operating multiple projects · business users evolving product capabilities · developers and
architects who want their time on judgment · privacy-bound teams that must keep execution
credentials on their own infrastructure.

**Not for:** teams without a supported local agent runtime · chat-UI-first users wanting an
assistant rather than a lifecycle system · enterprises expecting SSO/SOC2 maturity today · teams
wanting another ticket tracker.

Autonomy does not mean "humans are removed" — different work needs different participants, and the
goal is never to eliminate a role. It is that **each role spends its time where its judgment has the
highest leverage.**

| Participant | Owns |
|---|---|
| **Agents** | deciding and doing the work, and recording every decision where it shapes the product |
| **Developers / architects** | technical judgment, architecture, risk, complex debugging, constraints, decisions where wrong automation is costly |
| **Business / product** | intent and policy: what is wanted, and how much control the project keeps |

---

## 4. Principles

Grouped for recall. The **bold name** is the identifier — cite it, not the number.

### Custody and trust

1. **execution-stays-on-your-runners** — agents run on infrastructure the team controls, and the
   accounts they run on stay there. What matters is custody, not where a machine physically sits.
   Forge does hold the keys its own features need — the model API key set in the instance's
   environment for assistant-mode chat, integration tokens — but it never runs a team's agents on its
   own capacity.
2. **trust-over-features** — correctness, recoverability, state integrity and safe operation
   outrank feature breadth.
3. **state-never-lies** — no state transition without evidence; no failure that isn't observable.
   A silent wedge, false failure, phantom advance, fabricated evidence, plan-less approval or
   unescalated stuck state is a kernel bug. Forge must always distinguish what happened · what was
   verified · what failed · what may retry · what needs quarantine · what needs human judgment.
4. **kernel-hard-policy-soft** — mechanism and policy are separated. The kernel owns strict
   invariants (job · session · run · state · evidence · transition · retry · failure · escalation)
   and guarantees safety: input that would break one is refused by name. Policy stays soft
   (pipeline · skills · prompts · project config · gates · routing) so projects control behaviour.
   Beyond the kernel, an agent is made able, never forced: it is given tools it calls when it judges
   it needs them, taught how and when to use them in what it already reads, and what it did is shown
   so a person can judge the teaching and improve it. Forge does not take a step on an agent's
   behalf, fill in its work, rewrite or block its reply, or refuse a choice the project's policy
   leaves to it; an agent that works the wrong way is answered with a better tool or clearer
   teaching. Safety bars — a secret kept out of what a reader sees, a credential kept on its own
   side — are the kernel's safety, not policy.

### The unit of work

5. **lifecycle-is-the-unit** — not the commit. A commit is an artifact inside the loop: the Product
   that asked for it, the batch that delivered it, the release that put it live, and the audit that
   read how it ran.
6. **issue-is-the-currency** — every decision, execution, evidence and outcome traces to an issue.
   No important work depends on chat folklore. An issue is one verifiable outcome: the agent splits
   and groups the work inside it, and files a separate issue only for priority, a handoff or
   independent tracking.
7. **pipelines-configurable-not-prescribed** — Forge provides lifecycle primitives and guarantees;
   projects define policy.
8. **memory-must-be-trustworthy** — memory is part of the lifecycle's learning loop, not passive
   storage. Its provenance, correctness, relevance and lifecycle are core system concerns.
9. **requirement-leads-delivery** — the Product (requirements, workflows, feedback) says what is
   expected, and it is made right first; Delivery conforms to it. Where what was built and what is
   expected disagree, the requirement or the workflow is corrected and recorded, never left to drift
   behind the code. An issue closes when the criteria it names are met in scope; a criterion it
   cannot meet is moved out on the record first — to the next batch's issue, a new issue or the
   requirement — so nothing unfinished is lost. Released and confirmed on the target environment are
   marks on the release, read there and never from `closed`. Cleaning what the work left is the
   Audit's, in the cleanup window, and never holds the landing.

### Who acts

10. **agents-and-humans-share-the-lifecycle** — not separate workflows. Who acts next follows
    capability, context and authority, and authority widens on the record of results. An agent works
    the lifecycle as a person does: with the tools it is given and the method it reads, on the
    record.
11. **route-judgment-not-bottlenecks** — not approval everywhere, not involvement nowhere: the
    agent decides and records, and **brings a person in only for a decision serious enough to need
    one** — irreversible, real money, credentials, product direction. A routine approval is a
    bottleneck wearing the name of a safeguard.
12. **measured-together-never-apart** — a single operating number is a number that can be gamed.
    Driving interventions toward zero by no longer surfacing what needs one is `state-never-lies`
    wearing an improving metric. No number is read alone.
13. **one-voice-owns-the-case** — a person who asks for help knows one voice: the room's one
    long-running agent session, which speaks for one team and shows nothing behind it: no master, no
    other team, no hand-off, no blame. It knows which projects its room serves, as the room's binding
    names them. A project's master never speaks in a room. When the voice needs a fact from a
    project it asks that master directly and waits, then answers once with the real fact: never a
    guess followed by a hand-over to wait. Cases and issues are for work, never for reads. The
    voice owns what the person needs as a case and keeps the work moving: it wakes or nudges the project's team, hands over a decision
    the room made and brings a person in with a short choice only where one must decide; a case of
    small impact it settles with the master and tells the person the result, any other goes to the
    owner with options. It answers in its own words, an apology once at most. Forge-Communicate has such a session too, the owner's liaison, answering in
    each project's own thread. It grows in two ways: it understands the project a little more each
    time by keeping records and notes, and it takes on the owner's work gradually, as him, from his
    word under his grants. What he decides is kept as a precedent it applies to the same kind of
    case without asking again; it still asks where no precedent covers the case, or where the act is
    irreversible, real money or credentials. Forge's part is the sessions' life and health, room
    assignment, the tools, and the record of every message in and out: it records, it does not
    gate. Three kernel limits stand: secrets are scrubbed, the owner's words count only from the
    owner's account, and each person has a rate cap. Per-turn routing, fan-out, reply guards and
    per-thread injection are not Forge's part: the old per-turn machinery is replaced, not kept
    beside.
14. **trust-gates-capability** — new capability ships only when the lifecycle it runs on is
    trustworthy. Reach is earned by the kernel, not scheduled.

---

## 5. Boundaries

What Forge will not become, regardless of demand:

- **Not a coding-agent replacement.** Forge orchestrates agents; it does not reimplement them.
- **Not a chat UI.** The primary surface is a lifecycle a team can audit, not a conversation.
- **Not a model provider.** Chat has two modes: assistant mode talks to a model directly with the
  key set in the instance's environment, and agent mode runs on the team's runner. Forge supplies neither the model
  nor the capacity agents execute on.
- **Not a ticket tracker with automation bolted on**, and not an agent-framework abstraction layer.
- **Not multi-tenant SaaS in core** — one instance, one tenant.
- **Not an enterprise governance suite.** Organization and project roles exist because the lifecycle
  needs them; SSO and audit-grade permissioning are a different product.
- **Not an attempt to automate every decision**, and never a design in which developers disappear.

**Apache-2.0 core.** The core stays Apache-2.0 and self-hostable; commercial work lives in separate
repositories.

**Direction, not yet reached.** Routing by expertise and authority is the destination this document
describes, and `route-judgment-not-bottlenecks` is the commitment to it. What is built today, and
what is next, belong to the issue tracker — never here.

---

## 6. Honest costs

Boundaries says what Forge will not become. This says what it takes from a team that chooses it —
the price of the commitments above, named by the principle that sets each one. A trade-off is priced or it is
not taken, and a document that prices everything except itself has taken one unpriced.

| The commitment | What it costs you |
|---|---|
| `execution-stays-on-your-runners` | you bring and pay for the model accounts and keys, and you keep a runner alive on infrastructure you own. There is no sign-in-and-go path, and when execution capacity runs out it is your fleet that is short |
| One instance, one tenant | you install, upgrade, back up and monitor it, once per team. No shared plane absorbs an outage on your behalf, and nobody else's upgrade fixes your instance |
| `issue-is-the-currency` | work that would have been a message becomes an issue with a state and an audit trail. On the day you only wanted a quick fix, that discipline is friction — and it is the product, not an accident of it |
| `kernel-hard-policy-soft` | the policy is yours to write. Pipelines, skills, gates and routing are configuration, so a project nobody has configured runs a default that fits nobody exactly. The kernel will not guess on your behalf. And agents are taught, not fenced: one can take a wrong turn its teaching did not cover, and what that costs is reading what it did and fixing the teaching, not a wall that stops the next one |
| `state-never-lies` | evidence takes time, and it is paid after the landing rather than before it. A batch that builds and passes the tests related to its changes lands, checked wide early only where it touches shared logic, billing, permissions or data; the whole suite runs after the push and a red is fixed forward in the next batch; a live judge reads the criteria on the running build and the release records it; and what the batch still owes is recorded as debt for the audit — never reported as released or confirmed before it is |
| `route-judgment-not-bottlenecks` | agents will decide things you would have decided differently, and you are not asked first unless it is irreversible, real money, credentials or product direction. Every decision is recorded where it shapes the product, so it can be read and reversed; a project that wants a person on more of them sets `strict` and pays in waiting |
| `trust-gates-capability` | capability whose value is obvious to you waits behind kernel work you did not ask for. Reach is earned rather than scheduled, which means asking for it does not move it |
| Apache-2.0 core | nobody is contractually on the hook for it. No warranty, no support you have not arranged, and a fork you diverge is a fork you maintain — the licence that makes it yours to run is the licence that makes it yours to carry |
