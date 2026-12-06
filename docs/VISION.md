# Forge — Vision

> **Single source of truth for intent.** On contradiction with README, landing or GitHub description,
> this document wins. **Intent only.** Cite principles by name, never by number — `VISION: state-never-lies`.

---

## 1. What Forge is

**An open-source control plane for the software lifecycle — agents and humans working one
accountable loop, on infrastructure the team controls.**

Forge replaces the fixed human chain between tools with one loop, routed per decision to whoever,
agent or person, should make it. It does not remove humans; **it removes unnecessary human work and
human bottlenecks.**

> **A team that truly understands its projects operates N of them through agents — watching and
> deciding, not doing what agents can safely do.**

**Product → Delivery → Release → Audit → Product.** Product says what is worth building; Delivery
conforms; Release puts it live; Audit reads what landed and returns what it finds to Product.

---

## 2. Who

**For:** teams delivering client software · teams running several projects · business users evolving
a product · developers and architects who want their time on judgment · privacy-bound teams that keep
execution credentials on their own infrastructure.

**Not for:** teams without a supported local agent runtime · users wanting a chat assistant · enterprises
expecting SSO/SOC2 maturity today · teams wanting another ticket tracker.

---

## 3. Principles

The **bold name** is the identifier — cite it, not the number.

1. **execution-stays-on-your-runners** — agents run on infrastructure the team controls, never on Forge's own capacity.
2. **trust-over-features** — correctness and recoverability outrank feature breadth.
3. **state-never-lies** — no state transition without evidence, and no failure that isn't observable.
4. **kernel-hard-policy-soft** — the kernel refuses what would break its invariants, by name; everything else is project policy, and agents are taught, never forced.
5. **issue-is-the-currency** — every decision, execution and outcome traces to an issue, not to chat or a commit.
6. **memory-must-be-trustworthy** — memory is part of the learning loop, and its provenance and correctness are core concerns.
7. **requirement-leads-delivery** — the Product says what is expected and is made right first; Delivery conforms.
8. **route-judgment-not-bottlenecks** — who acts next follows capability, context and authority, and a routine approval is a bottleneck wearing a safeguard's name.
9. **measured-together-never-apart** — a single operating number can be gamed, so quality is read on delivery speed and release stability together.
10. **one-voice-owns-the-case** — a person who asks for help knows one voice, the room's agent, which speaks for one team and shows nothing behind it.

---

## 4. Boundaries

What Forge will not become, regardless of demand:

- **Not a coding-agent replacement**, a chat UI, or a model provider.
- **Not a ticket tracker with automation bolted on**, nor an agent-framework layer.
- **Not multi-tenant SaaS in core** — one instance, one tenant.
- **Not an enterprise governance suite.**
- **Not an attempt to automate every decision**, and never a design in which developers disappear.

The core stays Apache-2.0 and self-hostable.

---

## 5. Honest costs

- You bring the model accounts and keep a runner alive on your own infrastructure.
- You install, upgrade and back up one instance per team.
- Work that would have been a message becomes an issue.
- The policy is yours to write, and an agent can take a turn its teaching did not cover.
- Agents will decide things you would have decided differently, and you are not asked first.
- Capability you want waits behind kernel work you did not ask for.
- No warranty and no support you have not arranged.
