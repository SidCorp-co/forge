# forge-infra-agent

The process on an ops host that runs the commands Forge approved against the machines that host
reaches (docker, Kubernetes, Coolify), and reports what it saw. It has no dependency and is copied to
the host as is; Node 22.12 or later is the only requirement. Core decides whether a command may run;
the agent only runs what it can run as a named command and refuses the rest by name.

## What the host holds, and what core holds

| Held on the host | Never held by core |
|---|---|
| the config (`/etc/forge-infra/config.json`): which machines this host reaches, their targets and services | a machine's key, kubeconfig or API token |
| the env file (`/etc/forge-infra/env`): one project token per project and each key the config names | any value the env file holds |

Core is told none of the config: a command names a machine and a service, and the agent finds the way
here. A config key named token, password, secret, key or apiKey is refused when the agent starts
(`src/config.mjs`): name the environment variable that holds it instead.

## Install

1. A user and the directories it writes:
   `useradd --system --home /var/lib/forge-infra --shell /usr/sbin/nologin forge-infra`, then
   `install -d -o forge-infra -m 0700 /var/backups/forge-infra /var/lib/forge-infra /var/lib/forge-infra/handoff`.
   Put the user in the `docker` group only if the config lists a docker machine.
2. The code: copy `bin` and `src` to `/opt/forge-infra-agent`.
3. The config: start from `deploy/config.example.json`, to `/etc/forge-infra/config.json`, mode 0644 (it
   holds no secret). Every machine lists its `targets`; a machine shared by services also lists
   `services`, below.
4. The tokens: `deploy/env.example` to `/etc/forge-infra/env`, owner root, mode 0600. One token per
   project in `projects[].tokenEnv`: the token of an agent account that holds `servers.command` on that
   project, created by that project's admin. The token reaches only that project's commands, so one
   host serving several projects holds one token each.
5. The unit: `deploy/forge-infra-agent.service` to `/etc/systemd/system/`, then
   `systemctl daemon-reload && systemctl enable --now forge-infra-agent`.
6. Prove it once before trusting the unit: `forge-infra-agent /etc/forge-infra/config.json --once` as the
   `forge-infra` user, with the env file exported, makes one pass and prints each command it ran.

## Services on a shared machine

A machine can run services of several projects. When the config lists `services` for a machine, a
command must name one of them and can touch only that service's `targets`, each of which must be one
of the machine's own. A command naming a service the host did not list, naming none, or naming a target
of another service is reported failed, before any process starts, as `AGENT_SERVICE_NOT_HELD`,
`AGENT_SERVICE_REQUIRED` or `AGENT_TARGET_NOT_ALLOWED`. A machine that lists no `services` keeps its one
list of targets for every command: list services on any machine two projects share.

## When a command is never reported

Core stamps the time of every claim. A command or access grant claimed and not reported within 30
minutes (`CLAIM_LEASE_MS` in `packages/core/src/servers/rules.ts`) is closed failed, naming why, the next
time its project's commands are read; the agent reads them every pass. The agent's longest step is a
backup, which times out at ten minutes. A report that arrives after the lease is refused
(`SERVER_COMMAND_NOT_RUNNING`), and the agent logs it. What ran on the host is unknown in that case:
read its state before ordering the command again.

## Logs and stopping

The unit logs to the journal: `journalctl -u forge-infra-agent`. One line per refused claim or report,
one JSON line per command on stdout. SIGTERM ends the loop after the pass in hand.
