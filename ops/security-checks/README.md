# Security checks (REQ-149, ISS-2148)

`security-checks.cjs` holds the five checks as pure functions `(observation, params) -> findings`, and
two runtimes around them. Every finding is `{ fingerprint, summary }`, the shape of the finding door
(`POST /api/projects/:id/security/findings/report`). Only a fingerprint new against stored state alerts;
the same finding twice alerts once, one that went away and came back alerts again. No summary carries a
secret value. Every read is read-only. The project must opt in with a `security` block naming the check
(`dependency-audit`, `secret-scan`, `host-diff`, `edge-log`, `db-drift`); without it the door refuses
`SECURITY_NOT_ENABLED` and nothing runs.

Test: `pnpm --filter @forge/core exec vitest run ../../ops/security-checks/security-checks.test.mjs`.

| Check | Runs as | Cadence | Reads through |
|---|---|---|---|
| host-diff | script schedule | `*/15 * * * *` | declared server reads |
| edge-log | script schedule | `*/5 * * * *` | declared server `logs` read + the IOC list |
| db-drift | script schedule | `0 6 * * *` | one declared named `read` of the catalog |
| dependency-audit | box cron | `0 5 * * *` | the default branch of a dedicated clone |
| secret-scan | box cron | `7 * * * *` (or a push hook) | gitleaks over the new commits |

Two checks run on a box because they execute a scanner (`npm audit`, `govulncheck`, `cargo audit`,
`gitleaks`), which the sandbox cannot: it has no process, no network and no file.

## Script schedules (host-diff, edge-log, db-drift)

`POST /api/schedules { projectId, name, kind: "script", cron, script, params, ops }` as the project's
master. `script` is the whole text of `security-checks.cjs`; `params.check` picks the check. `ops.servers`
declares the reads (ISS-1225 c6: action `read` for a named read the machine's operator vetted, `logs` with
a tail up to 2000); the schedule's owner must hold `servers.read`. State is `ctx.state`; an alert is
`ctx.notify` plus a `::forge alert` line in `ctx.log`.

**host-diff** `params: { check: "host-diff", host: "<name>", learn?: true, allow: { users, keys, cronFiles, units, ports, containers, images, loginNets, ioc } }`.
Declare seven reads on the machine, `{ name, server, action: "read", params: { name: <same> } }`, and have
the operator vet these named reads (what each prints is the contract; override a name with `params.reads.<users|authkeys|cron|units|ports|containers|logins>`):

| name | prints |
|---|---|
| `sec_users` | `getent passwd` lines |
| `sec_authkeys` | `<user> <bits> SHA256:<fp> <comment> (<type>)` per key of every authorized-keys file (`ssh-keygen -lf`) |
| `sec_cron` | `<file>\|<line>` for `/etc/crontab`, `/etc/cron.d/*`, each user's crontab |
| `sec_units` | `systemctl list-unit-files --state=enabled --no-legend` |
| `sec_ports` | `ss -H -tulnp` |
| `sec_containers` | `docker ps --format '{{.Names}} {{.Image}}'` |
| `sec_logins` | `journalctl -u ssh --since '-20min' \| grep Accepted` |

`allow.ports` is the compose-published ports plus the host's own (22). `learn: true` records the first
firing as the baseline without an alert; leave it off to be told everything outside `allow` once.

**edge-log** `params: { check: "edge-log", logReads: ["edge_logs"], storefrontMax?: 5 }`; declare `edge_logs`
(and any other name in `logReads`) as `{ server, action: "logs", params: { tail: 2000 } }`. The IOC list
is read from `GET /api/projects/:id/security/iocs?scope=log`; an empty list fails the firing by name.
Traefik (JSON or common log) and nginx combined lines are read; `X-Forwarded-For` is used where traefik logs it.

**db-drift** `params: { check: "db-drift", expected: [...], allow: ["role|postgres", ...], reads?: { catalog } }`.
`expected` = `node ops/security-checks/drift-expected.cjs packages/core/drizzle/migrations` (regenerate it
when a migration lands). Declare `db_catalog` as a named `read` whose vetted body runs this on the
production database as an existing role (the catalog is readable by any role; no role is created):

```sql
select 'fn|'||case when n.nspname='public' then '' else n.nspname||'.' end||p.proname
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname not in ('pg_catalog','information_schema')
    and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e')
union all select 'trigger|'||c.relname||'.'||t.tgname from pg_trigger t join pg_class c on c.oid=t.tgrelid where not t.tgisinternal
union all select 'policy|'||tablename||'.'||policyname from pg_policies
union all select 'role|'||rolname from pg_roles where rolname !~ '^pg_';
```

Limits: functions are compared by name, so a hand-made overload of a migration's function is not seen;
roles need `allow` entries for the ones outside migrations (`role|postgres`, the app role).

## Box cron (dependency-audit, secret-scan)

`node security-checks.cjs <check> --project <project id> --repo <dedicated clone> [--branch main] [--dirs .,packages/runner] [--params params.json] [--state file]`.
It reports through the finding door with `forge-runner api` (`FORGE_RUNNER` names the binary) and prints
`::forge alert check=... fingerprint=... <summary>` for each `fresh` finding and one `::forge event` line,
and nothing when nothing is fresh. `--dry` (or no `--project`) dedupes against the local state file instead.
The clone is only ever fetched and checked out detached at `origin/<branch>`.

- **dependency-audit**: per directory, `npm audit --json` (package-lock.json), `pnpm audit --json`
  (pnpm-lock.yaml), `govulncheck -json ./...` (go.mod, symbol-level findings only), `cargo audit --json`
  (Cargo.lock). A tool that is missing, or output it cannot read, fails the run by name. `params.minSeverity`
  defaults to `moderate`.
- **secret-scan**: `gitleaks git` (v8.19+) with `--redact` over `<last scanned sha>..origin/<branch>`
  (the newest `params.initial`, default 50, on a first run or after a rewritten history). The last sha is
  kept only after a successful scan.

`--input <file.json>` gives the observation (the same shape the tests use) instead of collecting it.

## Not covered

An in-sandbox script cannot POST to the finding door (a script's `ctx.forge` is GET-only), so the three
schedule checks dedupe in `ctx.state` and tell `ctx.notify`; they do not write the finding record that
`acknowledge` acts on. Box runs do. A `ctx.security.report` door would close that.
