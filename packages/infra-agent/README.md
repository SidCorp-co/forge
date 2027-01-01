# forge-infra-agent

The process on an ops host that runs the commands Forge approved against the machines that host
reaches (docker, Kubernetes, Coolify), and reports what it saw. It has no dependency and is copied to
the host as is; Node 22.12 or later is the only requirement. Core decides whether a command may run;
the agent only runs what it can run as a named command and refuses the rest by name.

## What the host holds, and what core holds

| Held on the host, per project | Never held by core |
|---|---|
| the config (`/etc/forge-infra/<project>.json`): which machines that project reaches, their targets and services | a machine's key, kubeconfig or API token |
| the env file (`/etc/forge-infra/<project>.env`): that project's token, each key its config names, and each secret a machine's `secrets` maps | any value the env file holds |

Core is told none of the config: a command names a machine and a service, and the agent finds the way
here. A config key named token, password, secret, key or apiKey is refused when the agent starts
(`src/config.mjs`): name the environment variable that holds it instead.

## One agent per project

An agent holds one project's identity and nothing else (REQ-132). On a host shared by projects each one
has its own copy of everything below, so a leaked token or a compromised process reaches that project's
machines only:

| Per project `<p>` | Path or name |
|---|---|
| unix user and group | `forge-infra-<p>` (no `docker` group, no shell) |
| config, mode 0644 | `/etc/forge-infra/<p>.json` (one project in `projects`) |
| env file, root, mode 0600 | `/etc/forge-infra/<p>.env` (its token, `FORGE_INFRA_TOKEN_<P>`, and its keys) |
| working directories | `/var/backups/forge-infra/<p>`, `/var/lib/forge-infra/<p>` |
| unit | `forge-infra-agent@<p>.service` |
| Docker proxy (below) | `forge-docker-proxy@<p>.service`, socket `/run/forge-docker-proxy/<p>/docker.sock` |

A config naming two projects, and an environment that holds a second `FORGE_INFRA_TOKEN_*`, are each
refused when the agent starts as `AGENT_ONE_PROJECT_ONLY`, naming the tokens it found
(`src/config.mjs:parseConfig`, `assertOneIdentity`).

## Install

Once per host:

1. The code: copy `bin` and `src` to `/opt/forge-infra-agent`, and `deploy/forge-infra-agent@.service`
   and `deploy/forge-docker-proxy@.service` to `/etc/systemd/system/`.
2. The proxy (only where a config lists a docker or Coolify-shell machine), see *Docker through a
   filtering proxy*.

Then for each project `<p>` (its slug), as root:

1. A user and the directories it writes:
   `useradd --system --home /var/lib/forge-infra/<p> --shell /usr/sbin/nologin forge-infra-<p>`, then
   `install -d -o forge-infra-<p> -m 0700 /var/backups/forge-infra/<p> /var/lib/forge-infra/<p> /var/lib/forge-infra/<p>/handoff`.
   Never put the user in the `docker` group.
2. The config: start from `deploy/config.example.json`, to `/etc/forge-infra/<p>.json`, mode 0644 (it
   holds no secret). Every machine lists its `targets`; a machine shared by services also lists
   `services`, below.
3. The token: `deploy/env.example` to `/etc/forge-infra/<p>.env`, owner root, mode 0600: the token of an
   agent account that holds `servers.command` on that project, created by that project's admin, and the
   keys that config names. It reaches that project's commands, and on the machines that project is
   responsible for, the orders of other projects' services (*Services on a shared machine*).
4. The unit: `systemctl daemon-reload && systemctl enable --now forge-infra-agent@<p>`; for a project whose config lists no docker machine copy `deploy/forge-infra-agent-k8s@.service` instead and enable `forge-infra-agent-k8s@<p>`, which carries no proxy group. The units start `node` through `env`; where node is outside the unit's PATH, add `Environment=PATH=...` in a drop-in.
5. Prove it once before trusting the unit: `forge-infra-agent /etc/forge-infra/<p>.json --once` as
   `forge-infra-<p>`, with that env file exported, makes one pass and prints each command it ran.

Moving a host that runs one agent for several projects: first `chown root:root /var/lib/forge-infra /var/backups/forge-infra && chmod 0711` both, since the old `forge-infra` user owned them at 0700 and each project's user must traverse them to reach its own directory; write one config and one env file per project
from the old one, start each unit, and only then stop and remove the old unit, its `forge-infra` user and
its shared env file.

## Docker through a filtering proxy

A user in the `docker` group is host root: it can start a privileged container that mounts `/`. On a shared
host the agent therefore never holds the root socket. Each project's agent talks to its own filtering proxy,
which alone holds the socket and forwards only what this agent sends.

**Bought, not built: [wollomatic/socket-proxy](https://github.com/wollomatic/socket-proxy).** A single
static Go binary with one path regex per HTTP method, listening on a unix socket whose file mode and group
decide who may connect. Cost to run: one small process per project (a few MB of memory, no measurable CPU
on this traffic, no container, no database, no network port), one binary to update by hand, and its release
notes to read when it does. The flag names in `deploy/forge-docker-proxy@.service` are those of its
documentation at the time of writing: check `socket-proxy -h` after installing it and correct the unit if
a flag differs.

What the shipped allowlist (`src/socket-proxy.mjs`) permits, and nothing else:

| Method | Path (any `/v1.NN` prefix) | Used by |
|---|---|---|
| GET | `/_ping`, `/version`, `/containers/json`, `/images/json` | `docker ps`, `docker images`, version negotiation |
| GET | `/containers/<own>/json`, `/exec/<id>/json` | `docker inspect`, the exit code of an exec |
| POST | `/containers/<own>/exec`, `/exec/<id>/start`, `/exec/<id>/resize` | `docker exec` |

`<own>` is a name written out from the project's own machines: the listed container names of its docker
machines and `docker:` host targets, and for a Coolify shell the application uuid with its timestamp. A
container run or create, a start or kill of any container, a volume operation, a build, an image pull, and
an exec on any container that is not one of those names (any `coolify-*` container included) match nothing
and the proxy answers 403 (`src/socket-proxy.test.mjs`).

Set it up, once per host as root and then per project `<p>`:

1. Install the binary at `/usr/local/bin/socket-proxy` (wollomatic/socket-proxy publishes no binary: build it from the tag commit with `go build`, or copy it out of the image by digest, and record its sha256 with the host's notes) and create its
   user: `useradd --system --shell /usr/sbin/nologin forge-socket-proxy`, then `usermod -aG docker forge-socket-proxy`.
   This is the only account on the host that holds the root socket, and it forwards filtered calls only.
2. Per project: `groupadd --system forge-dp-<p>` and `usermod -aG forge-dp-<p> forge-infra-<p>`.
3. Render the allowlist from the project's config:
   `node /opt/forge-infra-agent/bin/forge-infra-proxy-rules.mjs /etc/forge-infra/<p>.json > /etc/forge-infra/<p>.proxy.env`
   (`deploy/docker-proxy.env.example` is the output for `deploy/config.example.json`). Re-run it whenever the
   config's targets change, then `systemctl restart forge-docker-proxy@<p>`.
4. In the config add the top-level `"dockerHost": "unix:///run/forge-docker-proxy/<p>/docker.sock"`. Every
   docker machine without its own `host` and every Coolify `shell` without its own `dockerHost` then speaks to
   that socket (`DOCKER_HOST`); a machine that names its own endpoint keeps it. A value that is not a
   `unix:///` path is refused when the agent starts.
5. `systemctl enable --now forge-docker-proxy@<p> forge-infra-agent@<p>`, then prove it as `forge-infra-<p>`:
   `DOCKER_HOST=unix:///run/forge-docker-proxy/<p>/docker.sock docker ps` lists, `docker exec <a target> true`
   runs, and `docker run --rm alpine true` and `docker exec coolify true` are each refused (403).
6. Remove the agent's user from the `docker` group (`gpasswd -d forge-infra-<p> docker`, and `forge-infra`
   once its units are gone), restart its unit, and check with `id forge-infra-<p>`.

What the proxy does not give: it sees paths, not request bodies, so an `exec` on an own container can still ask
for `Privileged` or `User: root` inside that container (a container-level limit, not the host's). With the
proxy only reads and exec reach Docker, so `restart`, `deploy`, `rollback` and `set_env` on a docker machine
(`docker restart`, `compose up`, `docker tag`) are refused by it: on a shared host they go through Coolify or a
tier-2 grant, and a machine that needs them keeps its own dedicated host. `container list` returns every
container's name on the host, which the proxy cannot filter. A `host` machine in `local` mode runs `docker:`
targets through the host's own transport, not the proxy: keep systemd units there on a shared host.

## Services on a shared machine

A machine can run services of several projects. When the config lists `services` for a machine, a
command must name one of them and can touch only that service's `targets`, each of which must be one
of the machine's own. A command naming a service the host did not list, naming none, or naming a target
of another service is reported failed, before any process starts, as `AGENT_SERVICE_NOT_HELD`,
`AGENT_SERVICE_REQUIRED` or `AGENT_TARGET_NOT_ALLOWED`. A machine that lists no `services` keeps its one
list of targets for every command: list services on any machine two projects share.

The agent of the project responsible for a machine also runs the approved orders of another project's
service on it while that project's own agent does not pass (ISS-2417): its pass, claim and report go
through its own project's door, and the result lands on the other project's record. So list every
service the machine carries, with its containers, in the responsible project's config, give each
other project's service on a scoped docker machine its own `scope` (*A compose or plain docker host*),
and re-render the proxy allowlist. Core hands it nothing else of that project: not its orders on other machines, and
not an order that hands that project's secrets or relays its access grant, which waits for that
project's own agent (`SERVER_ORDER_OWN_AGENT_ONLY`). Where neither agent passes, core refuses adding
a service and ordering on it as `SERVER_NO_INFRA_AGENT`, and fails an order already queued by that name.

## A plain host's services

A `host` machine runs `status`, `logs` and `restart` of the systemd units and docker containers its
`targets` list (`systemd:<unit>`, `docker:<name>`, a bare name is a unit), and nothing else. Its
`exec` says how: `{ "mode": "local" }` where the agent runs on the host, or `{ "mode": "ssh", "address",
"login", "keyFile", "sudo" }`, the key a file on this host and the host already in `known_hosts`. Over
ssh every argument is single-quoted for the remote shell. A unit or container the config did not list,
a host with no `exec`, or an action beyond the three is refused by name before any process starts.

## SSH certificates

A person holding `servers.shell` on a project asks Forge for a certificate to one of its `host` or
`docker` machines (`POST /api/projects/:id/servers/access-grants`, kind `ssh_cert`, scope `{ publicKey,
principal }`). Core passes the public key along; this agent signs it with the CA key on its own host and
reports the certificate, which is public. The certificate names one login, allows a terminal and
nothing else (no agent or port forwarding), and ends one hour after the request. Core never holds the
CA key, and the host's sshd refuses the certificate by itself after its end.

<!-- doc-citation: unchecked `AuthorizedPrincipalsFile` — an sshd setting, not a name in this tree -->

Set it up once per machine:

1. `ssh-keygen -t ed25519 -f /etc/forge-infra/ssh-ca -N ''` as root, then `chown forge-infra
   /etc/forge-infra/ssh-ca` and keep it mode 0600. The key never leaves the host.
2. On the machine's sshd: `TrustedUserCAKeys` naming the public half, and `AuthorizedPrincipalsFile`
   listing the logins Forge may certify.
3. In the config, on the machine: `"ssh": { "caKeyFile": "/etc/forge-infra/ssh-ca", "principals": ["deploy"] }`.
   A login outside that list, `root`, a machine with no `ssh`, and a grant that ended before the agent
   signed it are refused by name (`AGENT_SSH_PRINCIPAL_DENIED`, `AGENT_SSH_NOT_CONFIGURED`,
   `AGENT_SSH_EXPIRED`). A machine that only takes certificates needs no `targets`.

A signed certificate lives one hour; revoking its grant in Forge ends the renewal chain and cuts open sessions at once, and to close the machine to the current certificate sooner, remove its login from the
authorized principals. Each issue is a line of the machine's history, with who asked and until when.

## When a command is never reported

Core stamps the time of every claim. A command or access grant claimed and not reported within 30
minutes (`CLAIM_LEASE_MS` in `packages/core/src/servers/rules.ts`) is closed failed, naming why, the next
time its project's commands are read; the agent reads them every pass. The agent's longest step is a
backup, which times out at ten minutes. A report that arrives after the lease is refused
(`SERVER_COMMAND_NOT_RUNNING`), and the agent logs it. What ran on the host is unknown in that case:
read its state before ordering the command again.

## Kubernetes: direct key and its two guards

A `k8s` machine names the `kubeconfig` file of its cluster next to its `namespace` (direct key): an
absolute path on this host, owned by the agent's user, mode 0600. Only `kubectl` reads it; the agent
never opens, prints or reports it, and a machine without the path is refused when the agent starts
(on a shared host use the in-cluster kind, below). The key reaches the whole namespace, so the agent refuses, by name
and before any process starts (`src/k8s-guard.mjs`):

- `AGENT_TARGET_NOT_ALLOWED`: a workload the machine (or the command's service) did not list.
- `exec`, `delete_pod`: the pod is never named by the caller (`pod` is `AGENT_PARAM_UNKNOWN`). It is
  resolved from the listed workload's own selector and kept only if that workload owns it (owner
  reference); `index` picks among them by name. `AGENT_SELECTOR_EMPTY`, `AGENT_NO_OWNED_POD` otherwise.
- `AGENT_OWNER_APPROVAL_REQUIRED`: any change to a statefulset (restart, set_env, set_command, deploy,
  rollback, `scale`) and `delete` of a statefulset, deployment, service or configmap runs only on a
  command core marked `approved`, never `immediate` or `auto`, whatever the environment's name.

`exec`, `delete_pod`, `scale` and `delete` are core approval acts (`SERVER_APPROVAL_ACTIONS` in
`packages/contracts/src/servers.ts`): they wait for `servers.approve` on every environment and are never Auto.

The machine's `mode` in core (`direct_key` or `in_cluster`, declared when the machine is) is also an optional
`"mode"` here. `direct_key` names a kubeconfig file on this host. `in_cluster` is for an agent running as a pod: kubectl uses
the pod's service account (`KUBERNETES_SERVICE_HOST` and its port), HOME is pointed at nowhere so no ambient kubeconfig answers,
and the machine names no `kubeconfig` or `context` (refused at start). Outside a pod every command is refused
`AGENT_NOT_IN_CLUSTER` and nothing runs.

## Typed reads of the project's own store

`data_read { read, site?, state?, limit? }` on a `k8s` machine answers `site_status`, `site_orders` or
`system_alerts` and nothing else (`src/data-reads.mjs`). It runs at once, with no approval: the read is one
SELECT written in this agent, its values bound, executed in a pod of the app the project already owns, over
that app's own database connection, inside `START TRANSACTION READ ONLY`. No database role or credential is
added and none is printed; a failure answers its class and code (`AGENT_DATA_READ_FAILED`).

The operator names the app on the machine, or on each service where the machine is shared:

```json
"hub-cnw": { "targets": ["deployment/hub-cnw-api"], "dataReads": { "target": "deployment/hub-cnw-api", "container": "hub-cnw-api" } }
```

A service without it is refused `AGENT_DATA_READS_UNDECLARED` and never reads its neighbour's. A name outside
the list, SQL or a write is `AGENT_DATA_READ_UNLISTED`; a field no read takes is `AGENT_PARAM_UNKNOWN`. The
cluster key needs `create` on `pods/exec`, as `exec` and `backup_db` do. The reads are the hub's schema: the
app is a Laravel one with its console at the container's working directory and `php` on its path.

## Standing full rights

A machine that carries one project may declare `standingFullRights` in core. Each claim tells the agent the
flag and how many projects the machine carries (`machine`); the agent holds the flag only for one project and
ignores it on a shared machine, logging `AGENT_STANDING_SHARED`. Core approves nothing from the flag: host
root stays one approved session of at most an hour, and a statefulset change or delete still waits for an
approval. The flag widens no guard here.

## The cluster agent runs in the cluster

On a shared host a kubeconfig is a standing credential for every project that can read the host. The cluster
agent therefore runs as a pod, with the cluster's own service account, and the host holds no kubeconfig
(REQ-132 BC-3). `deploy/k8s/forge-infra-agent.yaml` is a ConfigMap (the config, one `in_cluster` machine) and
a Deployment (one replica, non-root, read-only root, no capability) under the project's existing
`hub-catalog` service account, whose Role is already scoped by `resourceNames`; the manifest defines no
Role. The token is a Secret `forge-infra-agent-token`. `deploy/k8s/Dockerfile` builds the image: node, a
pinned `kubectl` and a copy of `bin` and `src`.

1. Build and push the image (`--build-arg KUBECTL_VERSION=v1.xx.y`, the cluster's own minor), fill the
   `<...>` of the manifest, create the Secret
   (`kubectl -n <ns> create secret generic forge-infra-agent-token --from-literal=token=...`), apply it.
2. Check what the account can do before the host agent lets go: `kubectl auth can-i --as=system:serviceaccount:<ns>:hub-catalog
   <verb> <resource>/<name> -n <ns>` for each action the project's machines use. A pod list and a namespace
   `get` cannot be named by `resourceNames`; the agent's guards (below) are what narrow those.
3. Stop the host agent holding it: remove the machine's `kubeconfig` and `mode` from the host config (the machine
   now lives in the pod's config), restart the host unit, then delete the kubeconfig file from the host
   (`/etc/forge-infra/<p>.kubeconfig`) and from any other user's home on it. A machine left `direct_key`
   without its file is refused when the agent starts, so a forgotten line shows at once.
4. In-cluster, `kubectl get pods -n <ns>` as that pod works and `kubectl -n <other> get pods` is forbidden.


## Kubernetes: a change records the spec it replaces, rollback restores it

Before `set_env`, `set_command` or `deploy` alters a workload's pod template, the agent saves that template in its own
state dir (`stateDir`, default `/var/lib/forge-infra/state`; file 0600 in a 0700 directory, values never leave the host,
history carries names only). `rollback` patches the recorded template back with the machine's own scoped access and reads
no ReplicaSet, so a service account that cannot list them still rolls back. `AGENT_ROLLBACK_NO_RECORD` is refused when
nothing is recorded (there is no fall back to `kubectl rollout undo`), and `AGENT_ROLLBACK_RECORD_UNWRITABLE` refuses the
change itself when it cannot be recorded. A failed command's result opens with `FAILED:` and what failed.
The record also holds the image id the pods ran. `rollback` pins a container named by a tag to that digest, reports
the kept images in `after.kept`, and fails `AGENT_ROLLBACK_IMAGE_MISMATCH` when the pods run another one; a container
whose record holds no repository digest is applied as named and listed in `after.kept.byTagOnly`.

## Docker: deploy keeps the image it replaces, rollback runs it

On a docker machine scoped by compose project or label, `deploy` tags the image the container runs as
`forge-retained/<project>-<service>:previous` before it pulls, and pulls nothing if that tag cannot be set. `rollback`
tags the retained image back as the reference the container was started from and brings the compose service up with
`--pull never`; the image it leaves becomes the retained one, so a second rollback goes forward again.
`AGENT_NO_RETAINED_IMAGE` (no deploy through this agent has kept one) and `AGENT_NOTHING_TO_ROLL_BACK` (the container
already runs it) are refused before anything changes.
Both report the kept image in `after.kept`, and a rollback reads the container back: another image than the kept one is
`AGENT_ROLLBACK_IMAGE_MISMATCH`, and the retained tag stays where it was.

## A Coolify host

On a Coolify machine with `shell`, `backup_db` runs `pg_dump` inside the declared resource's own container through the host
docker (size, sha256 and entry count read back, file kept in `backupDir`). The dump is written beside its name and renamed only
once it is a custom-format dump: a failure is refused `AGENT_BACKUP_DUMP_FAILED` with its exit code and what the tool said, and
no file is kept. An application whose image has no `pg_dump` (its database is reached over the network) is dumped only where the
machine declares `"backupNetwork": { "dockerHost": <an endpoint that may run containers>, "images": { "<server major>": "<postgres
client image>@sha256:<digest>" } }`, else it is refused `AGENT_BACKUP_NETWORK_UNDECLARED`. The agent reads the app's own
`DATABASE_URL` in place, asks the server its version, and runs the image pinned for that major (never another) on the app's
network with `docker run --rm --network container:<app>`; the URL travels only in the environment of the docker client and the
client container, never in an argv, a result, a log or a file. `dockerHost` is its own endpoint because the filtering proxy of the
app's endpoint allows no container to be created. `rollback` runs the kept image through Coolify's own rollback door (`POST
/applications/<uuid>/rollback { commit }`, no configuration change, so no rebuild), after checking Coolify's `rollback-images`
lists it, and reads the image id of the container that runs afterwards: it reports done only when that is the kept image, else
`AGENT_ROLLBACK_IMAGE_MISMATCH`. A docker-image application is pointed at the kept tag. `AGENT_NO_RETAINED_IMAGE` is refused when none is kept.

`restart` waits for the deployment Coolify queues it as (`GET /deployments/applications/<uuid>`, up to two minutes) and
reports the application's status, image and, with `shell`, its container's image id and start time, before and after. A
deployment Coolify ends badly is `AGENT_RESTART_FAILED`; one not ended in that time, or whose state cannot be read, is
`AGENT_RESTART_UNCONFIRMED`: the restart was sent, so read the status before ordering it again.

A `coolify` machine is the Coolify host adapter: the agent holds the team API token (named by
`tokenEnv`, an upper-case environment variable NAME; a value there is refused when the agent starts) and
makes only per-application calls on the application uuids in `targets`. The token reaches every team
application, so the filter is the agent's (`src/coolify.mjs:assertDeclaredPath`): an application it did
not declare is `AGENT_COOLIFY_APP_NOT_DECLARED`, a list or any other path `AGENT_COOLIFY_CALL_UNSCOPED`,
both before the token is read. Adding `"shell": {}` (or `{ "dockerHost": "unix:///run/forge-docker-proxy/<p>/docker.sock" }`, the top-level `dockerHost` filling it by default)
gives the machine `exec`: `docker exec` into the containers named `<application uuid>[-<digits>]`, found
by the agent, never named by the caller (`index` picks among them). Without `shell` there is no `exec`.

**An `app_token` grant is a broker record, relayed by core.** The agent mints no credential and opens no port: it
keeps a record (`src/broker.mjs`) of the grant's handle, apps, operations and end under `brokerDir`, and the grantee (a
master on any host) calls core, which checks the grant and queues a `broker_deploy` or `broker_logs` command on the queue
the agent already polls. The agent re-checks the call against its own record (`AGENT_BROKER_APP_DENIED`,
`AGENT_BROKER_OPERATION_DENIED`, `AGENT_BROKER_GRANT_REVOKED`, `AGENT_BROKER_GRANT_EXPIRED`), runs it and reports; a
revoke drops the record at once. The old top-level `"broker": { listen, url }` key is refused when the agent starts.

**Broker logs come from the host's containers, not Coolify.** A `logs` call
would need `read:sensitive` on the Coolify token if it used Coolify's logs API, and that scope reads every team app's
environment, so the token stays deploy-only. The agent instead asks the machine's `shell.dockerHost`, the read-only proxy,
for `GET /containers/<name>/logs?stdout=1&stderr=1&tail=<1..500>` of the declared app's containers (found the way `exec`
finds them); it does not use the docker CLI, which would resolve the name to an id the proxy refuses. The endpoint is
`unix:///<path>` or `tcp://<host>:<port>`; anything else is refused `AGENT_TARGET_UNREADABLE`. An app whose containers cannot be found, or a machine with no `shell`, is refused
`AGENT_BROKER_APP_CONTAINERS_UNKNOWN`; there is no fallback. Output is scrubbed and cut to its tail before it leaves.

## A free-form kubectl line

`src/kubectl-argv.mjs:classifyKubectl` / `runKubectl` take one kubectl argv for a scoped session and
apply the k8s guards above to it: only get, describe, logs, top, exec, attach, port-forward, delete,
scale, patch, rollout and set image|env, on one declared object (`AGENT_TARGET_NOT_ALLOWED`); a pod only
if a declared workload owns it (`AGENT_POD_NOT_OWNED`), a workload given to exec or logs is rewritten to
the pod it owns; the owner-approval acts need an `approved` command; a namespace, cluster, selector,
file or credential flag (`AGENT_KUBECTL_FLAG_REFUSED`), an unknown verb or kind
(`AGENT_KUBECTL_VERB_UNKNOWN`, `AGENT_KUBECTL_KIND_UNKNOWN`) or a whole-kind list is refused by name.
A recorded session's `kubectl` line runs through it (see *Session lines*).

## Session lines

A recorded session (`POST /api/projects/:id/servers/sessions`, under an approved `root_session` grant, or an `ssh_cert` on
a docker or host machine) has its lines run by this agent: the holder orders one with `POST .../servers/session-lines`
(`{ sessionId, line }`), the agent lists the pending ones, claims each once (core signs it and refuses a session whose grant
was revoked, `SERVER_SESSION_NOT_OPEN`), runs it and reports what it printed. On a `k8s` machine a line is a kubectl argv,
through `classifyKubectl` with every guard above; on a `coolify` or `docker` machine it is a `docker exec` through the
executor's own `exec`. A line of a root session reaches the agent as `approved`, any other as `immediate`, so a statefulset change or a
delete needs the approved session. The line and its output are the session's own recorded entries, scrubbed before they are
stored; the raw order is dropped when its run ends, and a line claimed and never reported is closed failed after the lease.
A machine kind with no line (a host: its shell is the person's own certificate) is refused at core, `SERVER_SESSION_LINE_KIND`.

## What core offers

Core offers a machine only the actions this agent has an executor for (`serverActionsOf` in
`packages/contracts/src/servers.ts`; `src/action-parity.test.mjs` holds the two equal): a Coolify application takes no
`set_command`, `events` or `metrics`, a docker container no `set_command`, `scale` or `delete`,
and a plain host `status`, `logs` and `restart` only. An order for any other is refused at core by name before it can wait for an approval.

## A compose or plain docker host

A `docker` machine shared by projects carries `"scope": { "composeProject": "<name>" }` or
`{ "label": "forge.project=<slug>" }`. Every action checks the container's own labels first and refuses
`AGENT_TARGET_OUT_OF_SCOPE`. On a scoped machine `deploy` pulls and brings up the container's compose
service (files from the container's labels) and `exec` runs an argv in it.

A service on that machine may carry its own `scope`, the same shape, which replaces the machine's for every
order of that service (`status`, `logs`, `read`, `set_env`, `deploy`, `rollback`, `add_service` and the rest):
`"services": { "sidchat-stg": { "targets": ["sidchat-stg-rocketchat-1"], "scope": { "composeProject": "sidchat-stg" } } }`.
A service without one keeps the machine's, and a service scope gives the scoped writes to that service even on a
machine with none. A compose-project scope that names none of its service's targets (compose names a container
`<project>-<service>-<n>`) is refused when the agent loads its config, naming the service and the project; a label
scope is read from the container at each order. A target outside the service's scope is still refused
`AGENT_TARGET_OUT_OF_SCOPE`. A service an `add_service` creates under a service scope keeps that scope.

### Environment and versions of a compose service

`set_env` and a versioned `deploy` keep their state in one file per service, `<envDir>/<project>-<service>.override.json`
(mode 0600; the machine's `"envDir": "/abs/dir"`, owned by the agent's user; a machine without it refuses
`AGENT_ENV_DIR_UNSET`). Compose reads it after the project's own files, so `deploy`, `rollback` and `set_env` all
bring the service up with it.

- `set_env { target, env }` merges the variables into the file and recreates the service
  (`compose up -d --no-deps`). The values live in that file only: results and history list the names, and leave out a
  name that reads as a secret. A service that does not come up leaves the file as it was. A scoped machine only, as for
  `deploy`; dev and stg run at once, prod waits for `servers.approve`.
- `set_env { target, unset: [NAME, ...] }` removes variables, with or without `env` in the same command (a name in both is
  `AGENT_PARAM_INVALID`). On `k8s` it is `kubectl set env NAME-` and on `coolify` a delete of the variable by its own uuid;
  a compose service drops it from the override file. A name the agent has nothing to remove (not in coolify; in a compose
  service, not set through the agent: the project's own compose files set it) is refused `AGENT_ENV_NOT_HELD` before any
  change. The result and history list names only, and never a secret-named one. Core refuses nothing here: the same
  approval and Auto rules as a set apply.
- A `set_env` value `secret://<name>` is a secret this machine holds, on docker, k8s and coolify alike. The machine's
  config maps the name to a variable of the project's env file, `"secrets": { "hub-db-pw": "HUB_DB_PW" }`, and the agent
  writes that variable's value, never the reference; the value is scrubbed from every result like the agent's own
  tokens. A name the config does not map, or a variable left empty, fails the order `AGENT_HELD_VALUE_UNRESOLVED`
  naming the reference and the cause before anything is written. The agent's own token is refused as a `secrets`
  variable when it starts. A project secret, `secret://<scope>/<name>`, is handed by core beside the claim; one that
  arrives without its value fails `AGENT_PROJECT_VALUE_NOT_HANDED` the same way.
- Core refuses a `deploy` whose `version` is not a docker image tag (or is `latest`) at order time (`SERVER_COMMAND_VERSION_INVALID`), before the
  command exists; the agent keeps the same check at run time.
- `deploy { target, version }` takes an optional `version` that is any registry tag (`v1.4.2`, `2024-12-01.3`: 1 to 128 of letters, digits, `_` `.` `-`, not starting `.` or `-`;
  `latest` and anything else is refused `AGENT_PARAM_INVALID` naming that grammar). It pins the service's image to `<repository>:<version>` in the file,
  keeps the image it replaces as the rollback image, then pulls and brings up. A `deploy` without `version` drops the
  pin, so the compose file's own tag rules again.
- `rollback` is unchanged: it runs the kept image, and the pin and variables stay in the file.
- `add_service { name, image, ports?, volumes?, files? }` adds a new compose service of the project (REQ-152 BC-8). Each
  file's `secret://<scope>/<name>` is replaced by the value core handed at claim, written mode 0600 under
  `<envDir>/services/<compose project>-<name>/files/` and mounted read-only; the service gets its own `compose.json` there,
  in the scope's compose project (`forge-<slug>` with the scope's label, for a label scope), and is brought up. A service
  that already stands fails `AGENT_SERVICE_EXISTS`, a reference without its value `AGENT_PROJECT_VALUE_NOT_HANDED`, both
  before anything is written; one that does not come up has its container and files removed. The result names files,
  never values. On success a `forge-service.json` ledger beside its `compose.json` makes its container
  (`<compose project>-<name>-1`) a target of the machine, and a service of its own where the config lists `services`, so
  later orders reach it with no config edit; core records it as a service of the project.
- `remove_service { name }` stops and removes a service an `add_service` created (`docker compose rm --stop --force`)
  and then its folder, files and ledger included. A service without that ledger fails `AGENT_SERVICE_NOT_ADDED`
  with nothing run; a container that will not go fails the order and keeps the files, so it can be ordered again.

## Logs and stopping

The unit logs to the journal: `journalctl -u forge-infra-agent`. One line per refused claim or report,
one JSON line per command on stdout. SIGTERM ends the loop after the pass in hand.
