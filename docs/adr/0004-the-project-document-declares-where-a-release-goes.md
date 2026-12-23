# 0004 — The project document declares where a release goes

**Status:** accepted · **Date:** 2026-10-01 · **Supersedes:** a decision since deleted (the release chain on one `projects` column)

## Context

The release chain put a project's release path on one column, `projects.release_chain`. Each deploy
binding declared the `stages` it served, `preview` or `live`. What an environment was and how it
was tested lived in a third place, the `projects.environments` JSON. Whether production deployed
without a person was a fourth, `agentConfig.pipelineConfig.autoProdDeploy`.

The project document (`project-v1`, ISS-11) declares each of these once. Work lands on
`source.git.defaultBranch`. Each environment has a `tier`, at most one of which is `production`.
An environment `deploysFrom` a branch, and its `deployment` names the binding that deploys it,
with a `trigger`. `promotions` say how a change crosses from one branch to the next. Runtime
probes are declared per environment. With the document in place, the four older homes are second
copies of facts the document already states.

## Decision

The release path is read from the project document and nowhere else
(`packages/core/src/project-config/release-path.ts`):

- **Where a release starts.** It starts from `source.git.defaultBranch`.
- **Where it goes.** It goes to the production environment. The branch production deploys from
  must be reachable from the default branch by `promotions`. A path that cannot reach it is refused
  as `RELEASE_TARGET_UNDECLARED`, naming the gap. So is a production environment that is unbound
  or bound to an inactive binding, and an external one no promotion crosses into. An external
  production that one declared promotion reaches releases through that promotion's change request
  (REQ-63 BC-9..12, `packages/core/src/release-batch/promotion-release.ts`): the agent's cut
  names the change request (`promotion.request`) and states the roster, and Forge reads no host
  ancestry to check it (owner ruling 2026-10-29). Approval is the go to merge an open request; one
  already merged is cut as merged and asks no go. The operator's deploy record closes the roster. A
  draft shows the open or merged-and-unreleased request beside the waiting issues; a cut naming no
  request, or one the projection does not hold across the promotion, is refused by name
  (`RELEASE_PROMOTION_REQUEST_UNNAMED`, `RELEASE_PROMOTION_REQUEST_UNKNOWN`). A path of more than one crossing is refused at the
  config write as `PROMOTION_CHAIN_UNSUPPORTED` (`packages/core/src/project-config/rules.ts`), because a release
  performs one crossing and nothing carries the middle of a longer chain.
- **No production environment means Forge ships nothing.**
- **Which environment a deploy binding serves** is the environment whose `deployment.binding` names
  it. A binding has no `stages`, and a coolify connection has no `targets`.
- **The production gate** waives the human only where production's `trigger` is `on-land`.
- **The deploy lock** is keyed by environment name.
- **What an environment runs** is its environment state, read from the deployment record and from
  the probes it declares.
- **A release is proved** by production's probes that identify the source.

`release_chain`, `live_branch`, `release_model`, `release_strategy`, `autoProdDeploy`,
`projects.environments` and a binding's `stages` have no reader and no writer. Every door that
used to take one refuses it by name and points at `PUT /api/projects/:id/config`. ISS-16 dropped
the `projects` columns, `base_branch` among them: the default work branch the chain left as a column is
`source.git.defaultBranch`, the one place both facts are now read from. It also dropped
`webhook_secret` and `api_key`, which nothing consumed: the generic inbound webhook that read the
secret verified a delivery and then did nothing, and answers 404 `WEBHOOK_ROUTE_REMOVED` now. `scripts/check-retired-model.mjs` (rules `release-path-keys` and
`legacy-project-columns`) names any of them that reappears in source.

There is no data migration (design D8). An operator re-enters by hand what the old columns held,
read from `scripts/export-legacy-project-config.mjs` run against the database before the release.

## Consequences

<!-- doc-citation: unchecked `RELEASE_RUNNER_AMBIGUOUS` `RELEASE_MULTI_CHANNEL_UNSUPPORTED` `stableReads` — what this decision removed, named as gone -->

- **One production environment means one release channel.** `RELEASE_RUNNER_AMBIGUOUS` and
  `RELEASE_MULTI_CHANNEL_UNSUPPORTED` cannot arise, and they are gone.
- **A release has no verification window.** `project-v1` carries no `timeoutSeconds` or
  `stableReads`, and Forge waits on no reading to close a release: the release agent's record
  closes it (ISS-851).
- **Test credentials leave the project row.** A tester gets in through the testing profile an
  environment names. That profile holds `secret://` references. The one route that hands out the
  value behind one is `GET /api/jobs/self/testing-profiles/<profile>/secrets?actor=<actor>` (`self`, or
  the job's own id; `service=<service>` or `ref=<ref>` in place of `actor`)
  (`packages/core/src/project-config/testing-secrets.ts:resolveTestingSecrets`): it answers the one
  secret the read names, never the whole profile, and refuses a read naming none (ISS-868); only a
  running job's own credential, or a box's credential naming, in place of the job id, a live run a
  master on that box declared for a project the box serves (2026-10-27, adminhub-fe's stg judges),
  which `forge-runner api` sends in place of `self` said from inside that run's own checkout;
  only for the profile named by the environment whose `deploysFrom` is the target its issue's merge
  mark recorded; it audits each read (a job's on its event log, a run's on the issue) and scrubs each
  value from that job's or run's output.
- **forge-plugin reads the deleted fields.** It reads `releaseModel`, `liveBranch`,
  `releaseStrategy`, `environments` and a binding's `stages`. Those readers break until that repository moves to the
  document. This is a boundary, not an amnesty: this repository cannot edit it.
