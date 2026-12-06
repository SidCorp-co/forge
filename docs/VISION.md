# Forge — Vision

> **Single source of truth for intent.** README, landing and GitHub description derive from §1; on
> contradiction this document wins. **Intent only** — no architecture, versions, roadmap or status.
> **Cite principles by name, never by number** — `VISION: state-never-lies`.

---

## 1. What Forge is

**An open-source control plane for the software lifecycle — agents and humans working one
accountable loop, on infrastructure the team controls.**

An issue enters the right pipeline, agents execute wherever automation is safe, skills and project
memory supply the context, evidence proves what happened, and the next decision reaches whoever has
the judgment and authority to make it. Forge does not remove humans from the loop. **It removes
unnecessary human work and human bottlenecks.**

> **A team that truly understands its projects operates N of them through agents — watching and
> deciding, not doing what agents can safely do.**

Quality is read on real work by two figures together: delivery speed and release stability.

### The loop

**Product → Delivery → Release → Audit → Product**

**Product** says what is worth building and leads; **Delivery** conforms, fast, in batches;
**Release** puts each batch live once, read by a live judge; **Audit** reads what landed and how it
ran, and returns what it finds to the Product.

> **Agents decide and execute, on the record. Humans set policy.**

---

## 2. Why

Existing tools cover slices, and humans carry context between them by hand until that coordination
becomes the bottleneck. Forge replaces the fixed human chain with one loop, routed per decision to
whoever — agent or person — should make it.

---

## 3. Who

**For:** teams delivering client software · product and engineering teams running several projects ·
business users evolving a product · developers and architects who want their time on judgment ·
privacy-bound teams that keep execution credentials on their own infrastructure.

**Not for:** teams without a supported local agent runtime · users wanting a chat assistant rather
than a lifecycle system · enterprises expecting SSO/SOC2 maturity today · teams wanting another
ticket tracker.

Agents do the work; developers and architects own technical judgment and risk; business and
product own intent and how much control a project keeps.

---

## 4. Principles

The **bold name** is the identifier — cite it, not the number.

1. **execution-stays-on-your-runners** — agents run on infrastructure the team controls, and the
   accounts they run on stay there. Forge never runs a team's agents on its own capacity.
2. **trust-over-features** — correctness, recoverability and state integrity outrank feature
   breadth, and new capability ships only once the lifecycle under it is trustworthy.
3. **state-never-lies** — no state transition without evidence, and no failure that isn't
   observable. A silent wedge, false failure, phantom advance or fabricated evidence is a kernel bug.
4. **kernel-hard-policy-soft** — the kernel owns strict invariants (job, session, run, state,
   evidence, transition, retry, escalation) and refuses input that would break one, by name.
   Everything else is project policy. An agent is made able, never forced: it gets tools and
   teaching, and a person can see how it worked.
5. **issue-is-the-currency** — the lifecycle, not the commit, is the unit of work. Every decision,
   execution and outcome traces to an issue, one verifiable outcome; no work lives in chat folklore.
6. **memory-must-be-trustworthy** — memory is part of the learning loop, not storage; its
   provenance, correctness and relevance are core concerns.
7. **requirement-leads-delivery** — the Product says what is expected and is made right first;
   Delivery conforms. Where they disagree the requirement is corrected on the record, never left to
   drift behind the code. An issue closes when its criteria are met in scope; released and live are
   marks on the release, never issue statuses.
8. **route-judgment-not-bottlenecks** — agents and humans share one lifecycle, and who acts next
   follows capability, context and authority. The agent decides and records, and brings a person in
   only for what is irreversible, real money, credentials or product direction; a routine approval
   is a bottleneck wearing the name of a safeguard.
9. **measured-together-never-apart** — a single operating number can be gamed. Driving
   interventions to zero by no longer surfacing what needs one is `state-never-lies` wearing an
   improving metric.
10. **one-voice-owns-the-case** — a person who asks for help knows one voice, the room's agent, which
    speaks for one team and shows nothing behind it. It owns the case, keeps the work moving, and
    brings a person in only where one must decide. It takes on the owner's work gradually, from his
    word and precedents, asking where none covers the case.

---

## 5. Boundaries

What Forge will not become, regardless of demand:

- **Not a coding-agent replacement**, a chat UI, or a model provider — the team brings the model
  key and the runner capacity.
- **Not a ticket tracker with automation bolted on**, nor an agent-framework abstraction layer.
- **Not multi-tenant SaaS in core** — one instance, one tenant.
- **Not an enterprise governance suite** — SSO and audit-grade permissioning are a different product.
- **Not an attempt to automate every decision**, and never a design in which developers disappear.

The core stays Apache-2.0 and self-hostable.

---

## 6. Honest costs

A trade-off is priced or it is not taken; this is what Forge takes from a team that chooses it.

| The commitment | What it costs you |
|---|---|
| `execution-stays-on-your-runners` | you bring the model accounts and keep a runner alive on your own infrastructure; when capacity runs out, it is your fleet that is short |
| One instance, one tenant | you install, upgrade, back up and monitor it, once per team |
| `issue-is-the-currency` | work that would have been a message becomes an issue with an audit trail; for a quick fix that is friction, and it is the product |
| `kernel-hard-policy-soft` | the policy is yours to write, and agents are taught, not fenced: one can take a wrong turn its teaching did not cover |
| `state-never-lies` | evidence is paid after the landing, not before: the whole suite runs after the push and a red is fixed forward |
| `route-judgment-not-bottlenecks` | agents will decide things you would have decided differently, and you are not asked first; every decision is recorded so it can be reversed |
| `trust-over-features` | capability you want waits behind kernel work you did not ask for |
| Apache-2.0 core | no warranty and no support you have not arranged; a fork you diverge is yours to maintain |
