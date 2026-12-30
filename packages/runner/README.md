# Forge Runner

Lightweight pure-Rust CLI daemon that brokers between Forge **core** and the local
machine: pairs as a device, receives jobs over WebSocket, runs them with the Claude
Code CLI (future: codex), and streams events back.

Replaces the Tauri desktop app.

**What it is for:** [ADR 0009](../../docs/adr/0009-the-runner-is-a-thin-box-agent.md). The runner
does only what the machine alone can do (pair, run the agent, own worktrees and panes, stream
events, reap processes, self-update); every decision belongs to core.

## Layout

ADR 0009's crates, each depending only on those above it — the order is the dependency rule:

- `crates/runner-platform` — OS seams: config dir, credential store, process groups, `/proc`, git.
- `crates/runner-proto` — the frames core sends and the heartbeat conditions the box reports.
- `crates/runner-update` — self-update: fetch, verify and swap the binary.
- `crates/runner-transport` — `CoreClient` (REST) and the WebSocket.
- `crates/runner-core` — the box ledger (ISS-933) and the run/pane state it derives verdicts from.
- `crates/runner-workspace` — checkouts, worktrees, tmux panes, MCP config, reaping.
- `crates/runner-agent` — the `Runner` trait and its Claude Code implementation.
- `crates/runner-daemon` — the daemon: actors over a `watch` cancel, masters, pool jobs, recovery.
- `crates/forge-runner` — the `clap` binary.

Size: functions stay under 100 lines (`clippy.toml`), files under 800 (`scripts/check-runner-gates.mjs`).

## Subcommands

`forge-runner --help` is authoritative; the set today is:

| Command | What |
|---|---|
| `api` | Call any Forge REST endpoint with a personal access token (`gh api` shaped) |
| `setup` | Installed → running work: check tools, pair, pick projects, get checkouts, install the service, end on `doctor` |
| `login` | Pair this device: prints an approval URL (`--open` launches a browser); `--pat` stores a REST token instead |
| `bind` | Bind a project slug to a local repo path |
| `start` | Run the daemon — connect, accept jobs |
| `status` | Connection + runner status |
| `logs` | Say where this box's runner log is read |
| `config` | Inspect or edit local config |
| `doctor` | Diagnose the environment (claude CLI, git, cred store, core reachability) |
| `git-credential` | git credential helper: hand git an hour-long credential for one repository — a GitHub App token, or a ticket for Forge's git relay where the host (GitLab) is reached only through Forge |
| `hook` | Report a Claude Code hook event from inside a pane this daemon spawned, or a tmux pane an operator adopted |
| `gate` | Answer a pane's `PreToolUse`: has the work it is handing out been declared? |
| `service` | Install/uninstall the OS service (systemd/launchd) |
| `run` | Declare what a master is about to hand a subagent, and close it after |
| `runners` | List runners registered for this device |
| `master` | Look at, talk to, stand down and end this box's resident masters |
| `session` | `adopt` an operator's own Claude Code session in a tmux pane, watch-only, so its health reaches Forge; `release` ends the watch; `list` |
| `question` | Ask a person on this box's pairing, and read the answer back |
| `release` | `release range`: report what a release's commit range ships, read from the checkout that cut it, before `finish` |
| `sync` | Pull the latest skills for bound projects now (one-shot) |
| `update` | Self-update from the release manifest |

### `api` — the REST surface from a shell

```
forge-runner api issues                        # GET  /api/issues
forge-runner api /api/issues -X POST -d '{…}'  # or `-d -` to read stdin
forge-runner api projects -H 'X-Trace: abc' -i # extra header, show response headers
```

`issues`, `/issues` and `/api/issues` all mean the same endpoint. The project
slug comes from `--project`, else `$FORGE_PROJECT_SLUG`, else the sole bound
project — with two or more bindings it resolves to **nothing** rather than
guessing, so an ambiguous call is refused instead of hitting the wrong project.

A failure is reported twice: as an exit code (`--help` prints the table) and as
JSON on stderr carrying `retryable`, which is true only where the identical
request could later succeed — a 429, a 5xx, or a dropped connection on an
idempotent method. A conflict or a rejected body is never retryable, and
neither is a dropped connection on a `POST`/`PATCH`: that exits `10`
`DELIVERY_UNKNOWN`, because the write may already have landed and the only
safe next move is to read the state back. An answer whose body breaks off
before its end — core stopping mid-answer during a deploy — is `BODY_CUT`
whatever its status, never an empty success: a `GET` is sent again within the
rollover budget and then exits `9`; a `POST`, `PATCH`, `PUT` or `DELETE`
reached a handler that ran, so it exits `10` at once and is never resent. The response body of a failed
call goes to stderr and never stdout, so `… > out.json` leaves that file empty
on failure rather than filling it with an error shaped like an answer.

**Credential.** `api` speaks with a **personal access token**, not the device
token — a device token names a machine, and REST fences a caller by the
projects its credential may speak for. Mint one in the web UI under
Settings → API Tokens, then either:

```
forge-runner login --pat forge_pat_…   # stored beside the device token
export FORGE_PAT=forge_pat_…           # or per-shell, which wins over the store
```

The same token is what every job the box starts hands its Forge tools, so a
box holding none refuses its jobs, and `forge-runner doctor` fails on it.

**Reach.** A token bound to a project reaches that project and 404s on every
other — the same answer a project that does not exist gives, so a token cannot
be used to discover which project ids are real. Routes that resolve no project
(`/api/pat`, `/api/orgs`, `/api/admin`, `/api/me`) refuse a PAT outright with
`PAT_NOT_PERMITTED`: there is nothing there for the fence to bite on, and a
token that could mint another token would have no scope at all. A token minted
without the `write` scope gets `INSUFFICIENT_SCOPE` on anything but a read.

### A project pane's credential

A pane the box starts for a project — its master, or a pool job such as a release — acts as the
project's own **agent**, through one credential: the
token core mints for the checkout at provision
(`packages/core/src/devices/workspace-credential.ts:issueCheckoutCredential`).
It is held by the box's agent where the box was paired as one, and otherwise by the project's agent account, which a person
pairing the box hands it only while they hold `project.write` on the project.
It is fenced to that one project, so a pane cannot write another project's
records, and it is never served as a person.

Both halves of the pane read it. Its MCP `forge` server takes it from the
checkout's `.mcp.json`, unless the checkout's git tracks that file: the runner
writes no credential into a tracked file, refuses by name instead
(`crates/runner-workspace/src/mcp/config/mod.rs:write_persistent`), and
`forge-runner doctor` names a tracked one that already holds a credential. A
master pane over such a checkout gets the `forge` server in its owner-only
session config instead
(`crates/runner-workspace/src/mcp/config/master_session.rs:write_master_session`);
a person's `claude` there does not. Its `forge` CLI and `forge-runner api` borrow it through
`FORGE_BORROW_FROM`, which the daemon sets for every pane of the project
(`crates/runner-workspace/src/terminal/pane_env.rs:pane_env_in`) to
`<config>/forge-runner/master/<slug>/forge-cli.json` (`{url, token}`, `0600`,
written at provision). The box's stored PAT is never what a project's pane calls
its project with while that file stands: it is one person's, fenced to the projects
they named, and a job for any other project was answered `404 project not found`.
A checkout core sent no credential for gets no file, the daemon logs it as the
pane starts, and that pane's CLI reads its home's own account; `forge-runner api`
then names the credential it went out on whenever it is refused. A pane started
before its checkout was provisioned holds neither: re-provision, then end the
pane so the next sweep places it again.

A job is never run on a credential its project refuses. Before a job pane opens
with no checkout credential, the daemon asks core whether the stored PAT reaches
the project, and a refusal by name (`PAT_PROJECT_OUTSIDE_FENCE`, or a token core
no longer takes) fails the job at once, no pane opened. Inside a pane,
`forge-runner api` tells the daemon over the control socket when the pane's own
project refuses its credential, and the daemon ends the job on that refusal
instead of on the silence after the agent stops. Both endings lead with
`[CREDENTIAL_REFUSED]` (`crates/runner-core/src/job_exit.rs:credential_refused_reason`),
which core reads as terminal, so the job is not retried
(sidcorp-mail on sid-xeon-1-dev, 2026-10-28: 23 retries of one refusal).

`forge-runner run declare --project` takes the project's id or its slug, and
names the pane's own project when it refuses another. `--role` names the role the
run is dispatched as: core admits a `qa` or `reviewer` run over closed issues untaken,
refuses any other role a closed issue, and the box refuses a dispatch of another role onto it.
`--name` says what the run does in plain words, at most 80 characters; core refuses an empty name, a
longer one and one that is only issue keys, and a run declared without it reads by its issue's title.
`--worktree` names a tree that already stands, which the run adopts: no close, release or reaper
removes it, and `run close` says so. With `--cut <branch>` the box cuts the tree from the master's
checkout instead, from `--from <ref>` or `origin`'s default branch, and records that ref as the
tree's base. The release after the run ends fetches that one ref (15 s, no tags) where it tracks a
remote, and removes the tree once every commit's change is in the base (`git cherry`, so a rebase
landing from any clone counts). It keeps it, named, while it holds uncommitted files, an unlanded
commit, or a base it could not fetch or read (ISS-1016).

### A chat session's credential

A chat session — Agent mode, the Agents screen, a room escalation — runs as the person it
answers, under the `turn:<sessionId>` token core mints for that turn, which files no issue
(`packages/core/src/agent-sessions/chat-door.ts:isChatDoorSession`). Its shell runs as this box's
user, who can read every credential the box keeps, so core marks the turn `confined` and the box
runs it in a bubblewrap sandbox (`crates/runner-agent/src/claude_code/confine.rs`):

- **Out of view:** the home, `/tmp`, `/var` and `/run` are empty, so the stored PAT and device
  token, the master panes' borrowed credentials, other sessions' MCP configs, the `forge` CLI's
  account, `gh`'s token, SSH keys and the agent, the control and tmux sockets and the Docker socket
  are not there. The checkout's `.mcp.json` reads empty. Other processes are not visible.
- **Bound back:** the checkout (writable), its git directory (read-only, since the runner's own
  `git fetch` runs there with every credential the daemon holds), the executables on `PATH`,
  Claude Code's install and `~/.claude` (its login and transcripts), `config.toml` for
  `forge-runner api`'s core URL, the turn's own MCP config and attachments.
- **Environment:** built from a list — locale, trust roots and Claude Code's own login — plus
  `$FORGE_PAT` set to the turn token. Git has no push credential and asks for none.
- **Network:** a namespace of its own with only loopback, so no host, DNS resolver or abstract
  socket of the box is reachable. The proxy variables name `127.0.0.1:3128`, where
  `forge-runner egress-bridge` (the sandboxed program's parent) carries each connection to a
  proxy the runner holds outside (`crates/runner-platform/src/confine/egress.rs`). That proxy
  opens a connection only to the model's endpoint (`api.anthropic.com` and `platform.claude.com`,
  or the `ANTHROPIC_*_BASE_URL` hosts), the core, the URL-typed MCP servers the turn was handed
  and the hosts `[runner] chat_egress_allow` lists in `config.toml`; any other host is answered
  `403 CHAT_EGRESS_REFUSED`, naming it, and logged. Where the box reaches the network through an
  `http://` proxy of its own, the egress chains through it. `WebSearch` runs on Anthropic's side
  and is unaffected; `WebFetch` runs on this box, so it reaches the same hosts and no others. A
  stdio MCP server runs inside the sandbox and is held to the same list.

It needs Linux with `bwrap` installed. A box without it — and every macOS or Windows box —
declares `confinedChat: false` and `confinedChatNetwork: false` with the reason on its heartbeat,
`forge-runner doctor` prints it, and core refuses a chat turn there `BOX_CANNOT_CONFINE_CHAT`
rather than run it unconfined. Core requires `confinedChatNetwork`, so a runner that confined
the credential alone is refused the same way, naming the update.
A schedule fire is a run, not a chat, and runs with the box's view as before.

A dispatched run's pane is confined the same way when the box's owner sets `confine_runs = true`
under `[runner]` (off by default; set it false and restart the daemon to roll back). It keeps the
box's network and its checkout and git directory writable, sees the tools on its `PATH`, Claude's
own config, the caches in `confine_runs_writes` and the files in `confine_runs_reads`, and holds
only the environment it was placed with. The home, `/tmp`, the runtime directory and the runner's
`credentials.json` are empty to it. A box that cannot confine reports `confinedRuns: false` and
refuses the run `BOX_CANNOT_CONFINE_RUN`. Master panes are not yet confined.

### Skill delivery

Skills reach a runner without a manual step: `[skills] auto_pull` is **on by
default**, so a bound project's skills are pulled in the background as they are
published or updated. `forge-runner sync` forces that now. Device-wide shared
skills arrive over a second channel, the Claude Code plugin marketplace: every
device installs the first-party `forge` plugin from `SidCorp-co/forge-plugin` —
the `forge` CLI, the session hooks and the `issue-flow` driver skill a `drive`
job runs. It is on by default; `forge-runner config set plugins.enabled false`
opts a machine out, and `plugins.marketplace-repo` / `plugins.plugin-names`
point it elsewhere. `plugins.checkout` names a marketplace checkout on the box
that this runner's panes load those plugins from instead, with the registered
ones of the same names turned off for them, which is how a second runner sharing
the box's Claude config runs another plugin line; `plugins.ref` keeps that
checkout fast-forwarded to a branch on its origin. A path that is not such a
checkout, or a branch that is not on its origin, stops the daemon at start,
naming it. A config still naming the retired `forge-pipeline-skills`
marketplace is moved onto the first-party one at load, with a warning naming
the file.

```bash
cargo build --release
./target/release/forge-runner config set core-url <url>   # the installer does this for you
./target/release/forge-runner setup                       # pair + bind + service + doctor
```

A worktree under the checkout's `.claude/worktrees/` builds into the checkout's own
`packages/runner/target`, through the `build.build-dir` that `.claude/.cargo/config.toml` sets for
every directory beneath `.claude/`. The dependencies are compiled once per checkout; each worktree
keeps only its final binaries in its own `target`, so the paths above hold there too. Two worktrees
building at once take turns on cargo's lock (`Blocking waiting for file lock on build directory`),
and switching between them recompiles the workspace's own crates. The checkout itself, and CI,
build where they always did.

`setup` is the order the steps below go in, not a second implementation of
them: pairing is `login`'s, the checkout is the server's provisioning path
(`crates/runner-workspace/src/provision.rs`, the same one a web-UI assignment triggers), the
service is `service install`'s and the verdict is `doctor`'s. Every question it
asks has a flag, and with `--yes` or no tty it asks none — `--project`, `--path`, `--projects-root`, `--service` / `--no-service`. It ends
non-zero when doctor fails, so an unattended install fails where the gap is.

The steps by hand, when you want them one at a time:

```bash
./target/release/forge-runner login                       # prints the approval URL; --open for a browser
./target/release/forge-runner bind <slug> --path <dir>    # or --clone to have one provisioned
./target/release/forge-runner start
```

## What provisioning writes into a checkout

Provisioning writes the checkout's Forge orientation, which names one Forge instance (its project id
and slug), and changes no tracked file (`crates/runner-workspace/src/orientation.rs`):

- **The orientation** is written inline, in a Forge block, at the top of the main checkout's
  `CLAUDE.local.md`, which `.git/info/exclude` covers. Claude Code reads it in the checkout and in
  every worktree under `.claude/worktrees/`, which reads `CLAUDE.local.md` from the directories above.
  Anything a person wrote in the file stays below the block.
- **A committed `.forge/orientation.md`** is the repository's own and is left as committed, so pull,
  merge, rebase and checkout move it. `claudeMdExcludes` in the main checkout's
  `.claude/settings.local.json` keeps it, and every worktree's copy, from loading beside this
  instance's. This is the case of a repository worked from two Forge instances, such as epod or the
  catalog repositories on dev and on prod. forge-core commits none: its `.forge/.gitignore` keeps
  the path untracked. A committed orientation this instance would write byte for byte, imported by the
  committed `CLAUDE.md`, gets nothing added.
- **Every daemon start writes it again** into every bound checkout, under that checkout's provision
  lock (`crates/runner-workspace/src/orientation_record.rs`), so a box that upgrades onto a build
  that moves the orientation converges without a re-bind. A second start writes nothing. A start
  that cannot reach core asks again until core answers, then runs the start's pass. While the
  daemon runs it converges every checkout again every 15 minutes (`at refresh`), so project
  knowledge edited after the start reaches the checkout. A checkout already holding what core
  serves is not rewritten, and a refresh core did not answer leaves each checkout as it is.
  `forge-runner status` prints each checkout's last outcome under `orient`, and names any not
  converted with why.
- **A checkout an older runner held under `skip-worktree`** is converted by the next daemon start,
  provision or workspace refresh: the mark is lifted and the committed file restored. An untracked
  `.forge/orientation.md` an older runner generated is removed.
- A committed `CLAUDE.local.md` or `.claude/settings.local.json` is refused
  `PROVISION_WOULD_REWRITE_TRACKED`, and local settings that are not a JSON object
  `PROVISION_ORIENTATION_NOT_EXCLUDED`. Neither file is written then.

## Multiple instances on one machine (ISS-467)

To run several runners on one box — e.g. one per Claude account for
quota-failover — each must be a **distinct device**. Core dedups devices by
`(owner, sha256(machine_id))` and **rotates the token in place**, so without a
unique machine-id every `forge-runner login` from the same box collapses onto
one device row and overwrites the others' tokens (which knocks the running
daemons offline with `[ws] auth failed (401)`).

Give each instance its own identity and config before its first `login`:

```bash
# Per instance (e.g. account ai006):
export FORGE_RUNNER_MACHINE_ID=$(hostname)-ai006   # unique → distinct device row
export FORGE_RUNNER_CONFIG_DIR=$HOME/.config/forge-runner-ai006  # separate config.toml + credentials.json
export FORGE_RUNNER_CRED_STORE=file                # deterministic token store across shell/systemd
export CLAUDE_CONFIG_DIR=$HOME/.claude-ai006       # the account this instance runs as
forge-runner login --core-url <url>
forge-runner bind <slug> --path <dir>
forge-runner start
```

`FORGE_RUNNER_CONFIG_DIR` names the directory holding `config.toml` itself and wins over
`XDG_CONFIG_HOME`. The daemon hands it to every pane it starts, so a pane's `forge-runner`
reaches this instance while `XDG_CONFIG_HOME` stays the user's and every other tool there reads
its own config (ISS-574). An instance started under its own `XDG_CONFIG_HOME` still resolves
`$XDG_CONFIG_HOME/forge-runner`, and its panes are handed that directory the same way.

`FORGE_RUNNER_MACHINE_ID` must be set **before the first login** — it decides
which device row the runner claims. For a systemd unit, put these in the unit's
`Environment=` lines (one unit per instance) and disable `update.auto` if the
instances share a single binary. A dead/rotated token no longer crash-loops the
daemon: on `401` it logs loudly and backs off instead of exiting into a
fixed-interval restart loop. When you re-`login`, the daemon detects the new
token (within ~30s) and performs a single controlled restart to apply it across
every client (WebSocket + HTTP) — no manual `systemctl restart` needed.

## Deploying onto a box whose masters run in tmux (ISS-1304)

Masters run as `claude --bg` sessions since ISS-1268. A box upgraded from a runner whose masters
ran in tmux panes is moved over in this order:

1. **Pin.** `forge-runner config show` lists `[runner] claude_version`, which a passing
   `forge-runner claude canary <version>` moves. Unpinned, every placement is refused
   `CLAUDE_VERSION_UNPINNED`. A build from ISS-1304 on keeps the keys it does not know when it
   writes the file; an older one's `bind` or `config set` can still drop the pin, so read it again.
2. **Install** the new binary.
3. **Restart** the runner's service.
4. **Watch the cutover.** Each sweep, a master whose pane is idle (its session `idle` in
   `claude agents --json`, no background child or child run open) has its pane ended and its
   conversation resumed as a background session under the same id; the log says `its tmux pane
   was idle and is ended`. A busy one stays in tmux (`BG_CUTOVER_WAITS` in the log) and moves on
   a later sweep. While it waits, its own pane still declares, dispatches and closes its runs,
   and they move with its conversation.

A copy is two live rows for one master in `claude agents --json`, or one background row beside
the pane holding its conversation. The runner stops one at once (`BG_RESUME_COPIED`);
`BG_COPY_LEFT_RUNNING` means its stop did not take, and `claude stop <id>` ends it.

## Auto-update (ISS-392)

The daemon checks `{core}/api/install/latest.json` ~30s after start and every 6h.
When a newer release is published it downloads the matching binary, verifies its
sha256, runs the download's `--version` and requires the version and commit the
release names, swaps the executable, and hands over to it in place.

Auto-update is **ON by default**. Once the new binary stands on disk the daemon
**hands over** to it: the same process replaces its own image with the installed
build (`exec`), keeping its pid, its service unit and the control socket, so no
run, pane or job is stopped and no second daemon ever serves the box (ISS-1379).
A re-login (a new device token) hands over the same way, to a fresh image of the
same build.

```
update applied ─▶ wait, admission OPEN ──────────────▶ closing window ─────▶ exec the build on disk
                  · in-process chat turns              · admission refused     · same pid, same unit
                  · parked chat sessions are             by name, ≤ 10s        · control listener carried
                    checkpointed and closed            · requests in flight      (FORGE_RUNNER_CONTROL_FD)
                  · runs in the ledger hold nothing      are answered first    · connections waiting in its
                  │                                                              backlog are answered by
                  └─ 2h and still held ─▶ deferred: never closed, nothing          the new build
                                          stopped; next update check / re-login
download refused ─▶ nothing installed: the file the kernel will not run, the one that exits before
                    saying what it is, the one naming another version or commit, are refused before
                    the rename, and the path keeps the build every hook and command runs
exec refused (unix) ─▶ the kept build goes back on the path, admission reopens, the old build goes on
                       serving, the log names the path tried (it is never run under /bin/sh)
Windows             ─▶ refused by name: no download is taken and a re-login is not picked up; the
                       log says to stop forge-runner, install the release by hand and start it again
```

- **Nothing reaches the path that has not run.** The download is written beside
  the binary and its `--version` run (10s bound) before it is renamed over it:
  every hook, every master's `forge-runner run declare` and every command a
  person types runs that path, so a file that cannot run would stop the box
  declaring anything until somebody reinstalled by hand. A refused download
  installs nothing and the next check refuses it again.
- **The served build is kept.** The daemon's first install links the build it
  serves to `<binary>.served`, and a handover whose exec does not happen puts
  it back on the path. The file outlives a handover that works, and the next
  update replaces it. `forge-runner update` from a shell keeps none: it restarts
  the unit rather than handing over.
- **The new image serves the masters at once.** Just before the exec the daemon
  writes the master panes it serves to `masters-handed.json` in its config
  directory; the image that starts takes it only under its own pid and boot and
  within two minutes, and removes it either way, so a master's declaration is
  answered from the first second rather than from its first sweep.
- **What it waits on is this process's own work**: chat turns running inside
  the daemon, and parked chat sessions, which are checkpointed and closed
  (bounded by their 120s checkpoint budget). Runs in the ledger, bound or not,
  are not holders: they live in their panes, which the new image adopts, and
  their masters bind, answer for and close them across the handover.
- **Admission stays open while it waits.** Runs are declared, pool jobs taken,
  masters placed and nudged. It is refused only inside the closing window — at
  most 10s per attempt — with a reason that says the box is handing over and
  that nothing was recorded.
- **It speaks while it waits**: a line at the start and every 10 minutes naming
  what it waits on. `forge-runner status` says a waiting handover keeps
  admission open.
- **It is bounded at 2h.** In-process work that outlasts that defers the
  handover — admission was never closed, and the give-up line says so — and no
  handover is attempted again for 2h. The next attempt is the next update check,
  or the next re-login.
- **A master is outdated when what it runs on changed, not when the runner was
  rebuilt.** A pane loads its hooks, skill, environment, MCP config and plugins
  once, so the panes a new image adopts still run what they were placed with.
  The daemon records, at every placement, a digest of each: the forge-master
  skill text, the hooks it writes, the pane environment (short of the
  capability token), the MCP config, the launch line, the plugin set, and the
  master wire version (`master_build::MASTER_WIRE`, bumped only when the
  box-master protocol changes). The box sends core the digests as placed and as
  it would hand them now with every master verdict; whether the pane is
  outdated is core's reading (`packages/core/src/masters/verdict.ts:outdatedWhy`). A pane is
  outdated where one of them differs, and the verdict names it; a rebuild that
  changes none of them leaves every pane current. A pane with no record of
  them, or one this build cannot read, is outdated by name. An outdated
  pane decides only its replacement: until then core keeps it and it is nudged
  as a current master is, so owed work still reaches it. It is
  ended and placed again — in the same sweep, resuming its conversation — only
  when it holds no open run under the session this box serves it as (written
  onto its ledger row with the carry; a pane whose row names another, or whose
  carry left a run it could not read, is left running until that clears), its
  turn is affirmatively over (its hooks say so,
  or, unheard since the handover, its transcript's newest entry is a turn's
  end), its project has admissible work, and the conversation its row records
  has a transcript to resume (a successor without one starts cold). Otherwise
  it is kept, and where its successor could resume it, it drains: the box
  refuses its `run declare`, so a master that dispatches back to back runs out
  of open runs and reaches its replacement (a CI agent's graceful stop: finish
  what is held, take nothing new). The journal names every reason that holds
  and `forge-runner master kill <slug>`, which replaces it now; the master's
  standing in core says since when it is outdated and why. The pane placed in
  its stead takes its brief as this sweep's nudge, and is nudged from the next.
- **A declaration nothing binds is ended at 60 minutes.** A run declared and
  never bound to a subagent or a process holds its issues' leases and its
  master's one unbound slot; after an hour (every bound run measured on the
  fleet bound within 51 minutes) the box ends it naming its age, and the close
  loop returns its session and leases as it would after its master's close.

The first update INTO this behaviour is still taken by the build being replaced,
which drains the way that build does.

Until the handover, the daemon serves the build it started on while the newer
file stands on disk. `forge-runner status` prints both — `binary` for the file,
`daemon` for what the running daemon recorded it serves, with its handover — and
`forge-runner --version` adds a line on stderr when the two differ, leaving its
stdout unchanged.

**Both lines speak about one configuration: the one this command resolves.** A
box runs more than one daemon whenever somebody starts a second under its own
`FORGE_RUNNER_CONFIG_DIR` or `XDG_CONFIG_HOME`, and the `forge-runner-<id>` units are built for it. Where the
record names no live daemon — there is none, it is gone, its pid is now another
process, or the file will not parse — `status` says which of those holds, and
then looks at the `forge-runner start` processes running here. It names one only
where that process's own environment resolves to this configuration; one that
resolves to another is counted and its directory named, as what it is; one whose
environment cannot be read is named as unattributed rather than claimed either
way. It never reads a build off a process that wrote no record, because nothing
can (ISS-1223).

`forge-runner update --restart` asks the daemon, not the file. The file on disk
being the latest is exactly the state a deferred handover leaves — updated, not yet
turned over — so `--restart` there restarts the daemon when it is serving an
older build, says there is nothing to restart when it already serves this one,
and says which case holds when it cannot tell. It asks the same question after
an update it has just applied, where a daemon agreeing with the build of the
command is agreeing with the file that was replaced under it, and so lags by
construction. Where no daemon can be named at all there, it restarts the box's
one unit because the file that unit runs was replaced — saying, in those words,
that this is not a claim about whose daemon it is, and that a daemon started
some other way still runs the old build. Two things it will not do, on either
branch:

- **It never cuts into a handover that is under way.** A daemon handing over
  replaces itself once its in-process work ends, so a restart there would cut
  exactly that work. It names the cause and what it waits on instead, and leaves
  the box to turn itself over. A handover that was deferred is the opposite case
  and is restarted.
- **It restarts only the unit whose main process is that daemon.** The pid comes
  from one configuration's record, and on a box running a second daemon the
  single `forge-runner*.service` unit need not be it — restarting that one would
  leave the daemon that lagged lagging and stop another mid-job. Where no unit
  answers for the pid, it refuses by name and lists what each unit is running.
  Where this platform cannot confirm the pid is still that daemon, it restarts
  nothing at all: `status` declines to assert that identity, and a restart is
  that assertion with a `systemctl` behind it.

Control it without editing TOML:

```bash
forge-runner config set update.auto false   # opt this device out
forge-runner config set update.auto true    # opt back in
forge-runner config set update.manifest-url https://<core>/api/install/latest.json
```

The installer enables it by default; pass `--no-auto-update` to opt out at install
time: `curl -fsSL https://<core>/api/install.sh | sh -s -- --no-auto-update`.

## Where a release comes from (ISS-1165)

**Nobody cuts the tag.** A change under `packages/runner/` that lands on `main`
triggers `.github/workflows/runner-autorelease.yml`, which computes the next
version, creates `runner-v<next>` at the commit that landed, and calls
`runner-release.yml` in the same run — called and not triggered, because a tag
pushed with the workflow's own `GITHUB_TOKEN` starts no workflow run. What comes
out is a GitHub Release carrying the two `forge-runner-<target>` binaries,
`VERSION` and `COMMIT`. Core picks that up within 30 minutes and boxes with
`update.auto` apply it on their next check.

**`dev` has a line of its own (ISS-1358).** A push to `dev` touching
`packages/runner/` runs the same workflow and cuts `runner-v<X.Y.Z>-dev.<n>`, where
X.Y.Z is `main`'s newest release on Cargo's line, published through the same
`runner-release.yml` as a GitHub **prerelease**. `main`'s line reads no prerelease,
so it is unchanged. A core serves the dev line only where its
`RUNNER_RELEASE_CHANNEL` is `dev`; unset or `main`, it serves `main`'s releases.
A dev build sorts **above** the release it counts from and below the next one
(`0.18.0` < `0.18.0-dev.1` < `0.18.0-dev.10` < `0.18.1`), in core and in the
runner alike, so a dev box never takes `main`'s build of its number and never
skips a newer dev build. `forge-runner status` names the release a binary came
from, or says it is a hand build.

**A box checks when its core's build moves.** Every heartbeat answer names the
build `/api/install/latest.json` serves, and the daemon runs its update check the
moment that differs from the build its last check read, rather than waiting out
the six-hour timer. The check is the timer's own: the same `update.auto`, drain,
probation and rollback.

**`[workspace.package] version` in `Cargo.toml` is the LINE, not the released
version.** It declares the major.minor; the patch is the release counter that
`scripts/next-runner-version.mjs` reads off the existing tags, and the release
build stamps the result in through `FORGE_RUNNER_VERSION`. Raise the major or the
minor in `Cargo.toml` when a release deserves one; never the patch. The reason is
that `main` carries a required status check, so no CI push of a version-bump
commit can reach it — a tag push can.

**What a binary answers with is what core compares it against.**
`forge-runner --version` prints the released version and the commit it was built
from; a `cargo build` that nothing stamped prints Cargo's own version and
`unknown`, which is the truth about it — it is not a published build, and core
reports such a box as unknown rather than current rather than guessing.

The stamped commit is the newest commit that **touched `packages/runner`**, not the
head of the push that carried it: one push can hold a runner commit followed by an
unrelated one, and core reads the branch the same way, so stamping the push head
would leave a freshly updated box reading as behind for ever. A commit that a
**published** GitHub Release on its own line already carries is never released again
— a rerun of an older release job would otherwise publish that code under a version
higher than what followed it. An explicit cut of it is refused; the autorelease, run
by a push that changed only the release scripts, ends green with a notice instead. A tag with no published release (its
build failed or was skipped) is no release: the next run rebuilds under that same
tag, and cuts no new one beside it (ISS-1373, `scripts/cut-runner-tag.mjs`).

Withdrawing a release takes two acts, not one: core's
`packages/core/src/integrations/github/published-releases/fetch-release.ts` never moves `RUNNER_RELEASE_DIR` backwards
within its channel's line (switching the channel replaces the other line's build),
so deleting a tag and its GitHub Release leaves
the bad build still being served. Either delete `VERSION` and the
`forge-runner-*` assets from that directory on the core host, or publish a higher
corrective release — then read `/api/install/latest.json` back before reinstalling
anything.
