use clap::Args as ClapArgs;
use runner_core::degraded::RECENT_WITHIN_MS;
use runner_core::ledger::{short_id, Ledger, Unanswered, WhatEndsIt};
use runner_daemon::pool_reads;
use runner_platform::config::Config;
use runner_platform::cred_store;
use runner_proto::gate::{Condition, Last, Verdict};

use super::Ctx;

#[derive(ClapArgs)]
pub struct Args {}

pub async fn run(ctx: Ctx, _args: Args) -> anyhow::Result<()> {
    let cfg = Config::load()?;
    println!(
        "binary     {} ({}) — the file this command ran",
        runner_update::VERSION_LINE,
        runner_update::BUILD_TARGET
    );
    println!(
        "release    {}",
        runner_update::version::release_line(runner_update::release())
    );
    for line in daemon_lines() {
        println!("{line}");
    }
    for line in claude_daemon_lines() {
        println!("{line}");
    }
    println!(
        "core_url   {}",
        ctx.resolve_core_url(&cfg).unwrap_or_else(|| "—".into())
    );
    println!(
        "paired     {}",
        cfg.device_id
            .as_deref()
            .unwrap_or("not yet (forge-runner login)")
    );
    println!("token      {}", cred_store::active_backend());
    print_gate(&cfg);
    print_pool(&cfg);
    let now = runner_core::agent_activity::now_ms();
    for line in skill_lines(runner_platform::config::config_dir().as_deref(), &cfg, now) {
        println!("{line}");
    }
    for line in orientation_lines(runner_platform::config::config_dir().as_deref(), &cfg, now) {
        println!("{line}");
    }
    match Ledger::default_path() {
        Ok(path) => {
            for line in running_runs(&path, &cfg, now).await {
                println!("{line}");
            }
            for line in unanswered_runs(&path, &cfg) {
                println!("{line}");
            }
            if let Some(line) = rearmed_line(&path) {
                println!("{line}");
            }
        }
        Err(e) => println!("runs       no ledger path resolves on this box: {e}"),
    }
    if cfg.bindings.is_empty() {
        println!("bindings   —");
    } else {
        println!("bindings");
        for (slug, b) in &cfg.bindings {
            println!(
                "  {slug}  →  {}  [project_id: {}]",
                b.repo_path.display(),
                b.project_id.as_deref().unwrap_or("UNSET")
            );
        }
    }
    Ok(())
}

/// What the running daemon serves, which is not what this binary is once a
/// self-update has replaced the file under it (ISS-1223).
fn daemon_lines() -> Vec<String> {
    use runner_daemon::serving;
    let Some(dir) = runner_platform::config::config_dir() else {
        return vec![
            "daemon     no config directory resolves on this box, so no daemon record can be read"
                .to_string(),
        ];
    };
    serving::lines(
        &serving::read(&dir),
        &serving::Probe::this_box(),
        runner_update::CURRENT_VERSION,
        runner_update::BUILD_COMMIT,
        runner_core::agent_activity::now_ms(),
    )
}

/// The unit a Claude Code background daemon (`claude daemon run`) lives in, read from
/// `/proc/<pid>/cgroup` (ISS-2194): inside the runner's own service, a restart of that service
/// ends every session the daemon hosts.
fn claude_daemon_lines() -> Vec<String> {
    let Ok(procs) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for p in procs.flatten() {
        let name = p.file_name().to_string_lossy().into_owned();
        if !name.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let Ok(cmdline) = std::fs::read(p.path().join("cmdline")) else {
            continue;
        };
        let words: Vec<&[u8]> = cmdline.split(|b| *b == 0).collect();
        if !is_claude_daemon(&words) {
            continue;
        }
        let cgroup = std::fs::read_to_string(p.path().join("cgroup")).unwrap_or_default();
        out.push(format!(
            "cc daemon  pid {name} — {}",
            unit_of_cgroup(&cgroup)
        ));
    }
    out
}

fn is_claude_daemon(words: &[&[u8]]) -> bool {
    let base = |w: &[u8]| {
        String::from_utf8_lossy(w)
            .rsplit('/')
            .next()
            .unwrap_or("")
            .to_string()
    };
    words.first().is_some_and(|w| base(w).starts_with("claude"))
        && words.get(1) == Some(&b"daemon".as_slice())
        && words.get(2) == Some(&b"run".as_slice())
}

/// The last unit in a `/proc/<pid>/cgroup` path, with a warning where it is a `forge-runner`
/// service, whose restart would kill the daemon.
fn unit_of_cgroup(cgroup: &str) -> String {
    let path = cgroup
        .lines()
        .next()
        .and_then(|l| l.rsplit(':').next())
        .unwrap_or("");
    let unit = path
        .rsplit('/')
        .find(|c| c.ends_with(".service") || c.ends_with(".scope"))
        .unwrap_or("no unit");
    if path.contains("forge-runner") {
        format!("unit {unit} — INSIDE the runner's own service: restarting it kills every session")
    } else {
        format!("unit {unit} — apart from the runner's service")
    }
}

/// The sentence `--version` adds on stderr where a live daemon serves another
/// build than this binary's.
pub fn version_note() -> Option<String> {
    use runner_daemon::serving;
    let dir = runner_platform::config::config_dir()?;
    serving::version_note(
        &serving::read(&dir),
        &serving::Probe::this_box(),
        runner_update::CURRENT_VERSION,
        runner_update::BUILD_COMMIT,
    )
}

fn print_gate(cfg: &Config) {
    let _ = cfg;
    let Some(dir) = runner_platform::config::config_dir() else {
        return;
    };
    let now = runner_core::agent_activity::now_ms();
    for line in gate_reading(&dir, now) {
        println!("{line}");
    }
}

/// What `status` and `top` both print about the gate. `degraded::tally` reads
/// a marks file it cannot open, and a line it cannot parse, as no mark at all,
/// and a box with no marks prints nothing — so an unreadable record would read
/// as a gate that never failed open. That is said here instead (ISS-1341).
pub(crate) fn gate_reading(dir: &std::path::Path, now: i64) -> Vec<String> {
    let path = runner_core::degraded::marks_path(dir);
    let unparsed = match std::fs::read_to_string(&path) {
        Ok(body) => body
            .lines()
            .filter(|l| serde_json::from_str::<serde_json::Value>(l).is_err())
            .count(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => 0,
        Err(e) => {
            return vec![format!(
                "gate       UNREADABLE — {}: {e}. How many dispatches went through undecided cannot be said",
                path.display()
            )]
        }
    };
    let report = runner_core::degraded::report(dir, now);
    let mut out = gate_lines(&report.degraded, &report.undeclared);
    if unparsed > 0 {
        out.push(format!(
            "gate       {unparsed} line(s) of {} do not parse and are not in the counts above",
            path.display()
        ));
    }
    out
}

fn print_pool(cfg: &Config) {
    let Some(dir) = runner_platform::config::config_dir() else {
        return;
    };
    let now = runner_core::agent_activity::now_ms();
    for line in pool_lines(&pool_reads::report(&dir, now), cfg, now) {
        println!("{line}");
    }
}

/// The name an operator knows a project by where this box binds it, else its id.
fn project_label(cfg: &Config, project_id: &str) -> String {
    cfg.bindings
        .iter()
        .find(|(_, b)| b.project_id.as_deref() == Some(project_id))
        .map(|(slug, _)| slug.clone())
        .unwrap_or_else(|| project_id.to_string())
}

pub(crate) struct Running {
    pub run: runner_core::ledger::Run,
    pub keys: Vec<String>,
    pub unpushed: Option<u64>,
    pub changed: Option<usize>,
    pub acts: Vec<(&'static str, Option<i64>)>,
}

async fn running_runs(path: &std::path::Path, cfg: &Config, now: i64) -> Vec<String> {
    if !path.exists() {
        return Vec::new();
    }
    let read = Ledger::open_read_only(path).and_then(|led| {
        led.open_runs()?
            .into_iter()
            .map(|run| {
                let keys = led
                    .issues(&run.run_id)?
                    .into_iter()
                    .map(|m| m.issue_key)
                    .collect();
                Ok((run, keys))
            })
            .collect::<runner_platform::error::Result<Vec<_>>>()
    });
    let runs = match read {
        Ok(runs) => runs,
        Err(e) => {
            return vec![format!(
                "running    UNREADABLE — {}: {e}. Which runs are open cannot be said",
                path.display()
            )]
        }
    };
    let mut rows = Vec::with_capacity(runs.len());
    for (run, keys) in runs {
        let tree = run.worktree_path.clone();
        let signs = runner_daemon::run_progress::worktree(&tree, now).await;
        let ago_at = |ms: Option<u64>| ms.and_then(|m| i64::try_from(m).ok()).map(|m| now - m);
        let transcript = run.agent_transcript.as_deref().and_then(|t| {
            std::fs::metadata(t)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .and_then(|d| i64::try_from(d.as_millis()).ok())
        });
        let acts = vec![
            (
                "commit",
                ago_at(signs.as_ref().and_then(|w| w.commit_ago_ms)),
            ),
            (
                "file write",
                ago_at(signs.as_ref().and_then(|w| w.changed_ago_ms)),
            ),
            ("transcript write", transcript),
            ("turn end", run.turn_ended_at_ms),
            ("declared", Some(run.created_at.saturating_mul(1000))),
        ];
        rows.push(Running {
            unpushed: runner_daemon::run_progress::unpushed(&tree).await,
            changed: runner_daemon::run_progress::changed(&tree).await,
            run,
            keys,
            acts,
        });
    }
    running_lines(&rows, cfg, now)
}

pub(crate) fn running_lines(rows: &[Running], cfg: &Config, now: i64) -> Vec<String> {
    if rows.is_empty() {
        return vec!["running    no open run on this box".to_string()];
    }
    let mut out = vec![format!("running    {} open run(s)", rows.len())];
    for r in rows {
        let project = r
            .run
            .project_id
            .as_deref()
            .map(|p| project_label(cfg, p))
            .unwrap_or_else(|| "no project".to_string());
        let keys = if r.keys.is_empty() {
            "no issue".to_string()
        } else {
            r.keys.join(", ")
        };
        let progress = match (r.unpushed, r.changed) {
            (Some(c), Some(f)) => format!("{c} commit(s) on no remote, {f} file(s) changed"),
            (Some(c), None) => format!("{c} commit(s) on no remote"),
            _ => "its checkout cannot be read".to_string(),
        };
        let last = r
            .acts
            .iter()
            .filter_map(|(what, at)| at.map(|at| (at, *what)))
            .max_by_key(|(at, _)| *at);
        let last = match last {
            Some((at, what)) => format!("last activity {} ago ({what})", span(now - at)),
            None => "no activity read".to_string(),
        };
        out.push(format!(
            "  {}  {project}  {keys}  {progress}; {last}",
            short_id(&r.run.run_id)
        ));
    }
    out
}

/// The runs no master on this box answers for, read without writing the
/// ledger. Every pane's `run close` refuses such a run as another master's, so
/// this is where an operator is told of it, and of what will end it
/// (ISS-1355). A ledger that cannot be read says so rather than reading as
/// none.
fn unanswered_runs(path: &std::path::Path, cfg: &Config) -> Vec<String> {
    if !path.exists() {
        return vec![format!(
            "runs       no ledger at {} — a daemon creates it at its first start, so no run can be read",
            path.display()
        )];
    }
    let read = Ledger::open_read_only(path).and_then(|led| led.runs_no_master_answers_for());
    match read {
        Ok(runs) => unanswered_lines(&runs, cfg),
        Err(e) => vec![format!(
            "runs       UNREADABLE — {}: {e}. Which runs no master answers for cannot be said",
            path.display()
        )],
    }
}

/// How many releases given up on under the retired shared-checkout rule a
/// daemon start re-armed, which the journal names one by one. Nothing where
/// there is no ledger: `unanswered_runs` already says so.
fn rearmed_line(path: &std::path::Path) -> Option<String> {
    if !path.exists() {
        return None;
    }
    Some(
        match Ledger::open_read_only(path).and_then(|led| led.rearmed_release_refusals()) {
            Ok(0) => "releases   none re-armed at a daemon start".to_string(),
            Ok(n) => format!(
                "releases   {n} given up on under the retired shared-checkout rule, re-armed once \
                 at a daemon start — the journal's [release] lines name each"
            ),
            Err(e) => format!(
                "releases   how many were re-armed at a start cannot be read ({e}); a daemon on \
                 this build records it at its first start"
            ),
        },
    )
}

fn unanswered_lines(runs: &[Unanswered], cfg: &Config) -> Vec<String> {
    if runs.is_empty() {
        return vec!["runs       none that no master on this box answers for".to_string()];
    }
    let mut out = vec![format!(
        "runs       {} no master on this box answers for — `run close` refuses each as another master's",
        runs.len()
    )];
    for u in runs {
        let project = u
            .run
            .project_id
            .as_deref()
            .map(|p| project_label(cfg, p))
            .unwrap_or_else(|| "no project".to_string());
        let keys = u
            .issues
            .iter()
            .map(|m| m.issue_key.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        out.push(format!(
            "  {}  {project}  {keys}  declared under {} — {}",
            u.run.run_id,
            short_id(&u.run.master_session_id),
            what_ends(u)
        ));
    }
    out
}

fn what_ends(u: &Unanswered) -> String {
    match u.what_ends_it() {
        WhatEndsIt::NextSweep => "its marks close it, so the next recovery sweep ends it".into(),
        WhatEndsIt::SessionOver => {
            "core has not called its session over; recovery releases it once it does".into()
        }
        WhatEndsIt::OperatorRelease => format!(
            "its release was given up on; `forge-runner run release {}` has the next sweep try again",
            u.run.run_id
        ),
        WhatEndsIt::CheckoutRelease => "recovery still owes its checkout back".into(),
        WhatEndsIt::LeasesBack(keys) => format!(
            "its checkout is back and its session over; recovery is still reading its lease on {} back",
            keys.join(", ")
        ),
        WhatEndsIt::NothingNoProject => {
            "nothing on this box: its row records no project, so no sweep can tie it to a master"
                .into()
        }
        WhatEndsIt::NothingMasterUnknown => format!(
            "only its project's master pane, whose session this ledger does not record: `forge-runner run close {}` from that pane, if it declared it",
            u.run.run_id
        ),
    }
}

/// What `status` and `doctor` both print about this box's pool reads. An empty
/// record says no failure is recorded and claims nothing more: a box that never
/// read a pool has no failures either (ISS-1234). An unreadable one says so,
/// and what it costs while it stands.
pub fn pool_lines(
    record: &Result<Vec<runner_proto::pool_read::Condition>, pool_reads::Unreadable>,
    cfg: &Config,
    now: i64,
) -> Vec<String> {
    let conditions = match record {
        Ok(conditions) => conditions,
        Err(e) => {
            return vec![format!(
            "pool       UNREADABLE — {e}. The heartbeat carries no pool report while it stands, \
                 so core keeps the last one it stored, and no failed read is recorded; \
                 remove the file to start a fresh record"
        )]
        }
    };
    if conditions.is_empty() {
        return vec![format!(
            "pool       no failed pool read recorded in the last {}",
            span(pool_reads::WINDOW_MS)
        )];
    }
    let mut out = vec!["pool".to_string()];
    for c in conditions {
        let who = project_label(cfg, &c.project_id);
        let newest = format!(
            "newest {} ago: {}",
            span((now - c.last_failure.at).max(0)),
            c.last_failure.what
        );
        let count = if c.count_is_floor {
            format!("at least {}", c.failures)
        } else {
            c.failures.to_string()
        };
        out.push(match c.verdict {
            runner_proto::pool_read::Verdict::Blind => format!(
                "  {who}  BLIND — cannot read the pool for {} ({} consecutive failed read(s), {count} in the last {}); {newest}",
                span((now - c.unread_since.unwrap_or(c.last_failure.at)).max(0)),
                c.consecutive,
                span(c.window_ms)
            ),
            runner_proto::pool_read::Verdict::Intermittent => format!(
                "  {who}  intermittent — {count} failed read(s) in the last {}; {newest}; reading again for {}",
                span(c.window_ms),
                c.recovered_at
                    .map(|r| span((now - r).max(0)))
                    .unwrap_or_else(|| "an unrecorded time".into())
            ),
        });
    }
    out
}

/// The lines, separated from the printing so what is claimed can be asserted.
fn gate_lines(degraded: &Condition, undeclared: &Condition) -> Vec<String> {
    if degraded.count == 0 && undeclared.count == 0 {
        return Vec::new();
    }
    let mut out = vec!["gate".to_string()];
    out.extend(kind_lines(
        "undeclared",
        "hand-off(s) reached a subagent with nothing declared for them",
        undeclared,
    ));
    out.extend(kind_lines(
        "degraded  ",
        "dispatch(es) went through because the gate could not decide",
        degraded,
    ));
    out
}

const INDENT: &str = "             ";

fn kind_lines(label: &str, what: &str, c: &Condition) -> Vec<String> {
    if c.count == 0 {
        return Vec::new();
    }
    let verdict = match c.verdict {
        Verdict::FailingOpen => " — FAILING OPEN",
        _ => "",
    };
    let mut out = vec![
        format!("  {label} {} {what}{verdict}", c.count),
        format!("{INDENT}{}", rate_line(c)),
    ];
    for r in &c.by_reason {
        out.push(format!("{INDENT}{:>5} × {}", r.count, r.reason));
    }
    if let Some(last) = c.last.as_ref() {
        // Where one reason stands for the whole count, the line above has
        // already said it, and saying it twice is noise in the place a reader
        // is trying to see what changed.
        let already_said = c.by_reason.len() == 1 && c.by_reason[0].reason == last.detail;
        if !already_said {
            out.push(format!("{INDENT}newest: {}", last.detail));
        }
        if let Some(about) = admitted(last) {
            out.push(format!("{INDENT}it admitted: {about}"));
        }
    }
    out
}

/// The number as a rate over a window, which is the only form it means
/// anything in. `278` alone reads as history; `75/day over 3d 17h, last 4m ago`
/// reads as what it is (ISS-1192).
fn rate_line(c: &Condition) -> String {
    let mut parts = Vec::new();
    match (c.per_day, c.window_ms) {
        (Some(rate), Some(window)) => parts.push(format!("{rate:.0}/day over {}", span(window))),
        _ => parts.push("over too short a window to state a rate".to_string()),
    }
    if c.trimmed {
        // What the flag knows is that the file stands at its cap, not that
        // anything was actually dropped. Stating the stronger thing would make
        // the count read as a lifetime total that went down.
        parts.push(
            "of what is kept — the file is at its cap, so older marks may have been dropped"
                .to_string(),
        );
    }
    if let Some(since) = c.since_last_ms {
        parts.push(if since <= RECENT_WITHIN_MS {
            format!("last {} ago, still climbing", span(since))
        } else {
            format!("last {} ago, nothing since", span(since))
        });
    }
    parts.join("; ")
}

/// What the newest mark let through, where the process that wrote it knew.
fn admitted(l: &Last) -> Option<String> {
    let mut bits = Vec::new();
    if let Some(role) = l.role.as_deref() {
        bits.push(format!("role `{role}`"));
    }
    if let Some(agent) = l.agent.as_deref() {
        bits.push(format!("agent {agent}"));
    }
    if let Some(tool) = l.tool_use.as_deref() {
        bits.push(format!("tool call {tool}"));
    }
    match (l.run.as_deref(), l.run_unknown.as_deref()) {
        (Some(run), _) => bits.push(format!("run {run}")),
        (None, Some(why)) => bits.push(format!("no run — {why}")),
        (None, None) => {}
    }
    if let Some(source) = l.source.as_deref() {
        bits.push(format!("marked by the {source}"));
    }
    if bits.is_empty() {
        None
    } else {
        Some(bits.join(", "))
    }
}

/// What the forge-master install did in each bound checkout, as the daemon,
/// `bind` or a provision last recorded it (ISS-1357). The record is the only
/// source that knows the server's assignments without asking core, so where it
/// is absent the bindings `config.toml` names are all this can list.
pub(crate) fn skill_lines(dir: Option<&std::path::Path>, cfg: &Config, now: i64) -> Vec<String> {
    use runner_workspace::master_skill::{self, path_in, Read};
    let Some(dir) = dir else {
        return vec![
            "skill      no config directory resolves on this box, so no install record can be read"
                .into(),
        ];
    };
    let path = master_skill::record_path(dir);
    let entries = match master_skill::read(dir) {
        Read::Unreadable(why) => {
            return vec![format!(
                "skill      UNREADABLE — {why}, so what the forge-master install did in each checkout cannot be said"
            )]
        }
        Read::Absent => {
            let mut out = vec![format!(
                "skill      no install record at {} — the daemon writes one at every start, and a daemon older than this build writes none; a project assigned to this box only on the server cannot be named here until it does",
                path.display()
            )];
            for (slug, b) in &cfg.bindings {
                out.push(format!(
                    "  {slug}  no install recorded ← {}",
                    path_in(&b.repo_path).display()
                ));
            }
            return out;
        }
        Read::Record(r) => r.entries,
    };
    let mut out = vec![format!(
        "skill      the forge-master skill in each bound checkout, as last installed ← {}",
        path.display()
    )];
    for e in &entries {
        out.push(format!(
            "  {}  {} {} ago: {}",
            e.slug,
            e.point.word(),
            span(now.saturating_sub(e.at_ms).max(0)),
            e.outcome.says(e.path.as_deref(), &e.build)
        ));
    }
    for (slug, b) in &cfg.bindings {
        if !entries.iter().any(|e| &e.slug == slug) {
            out.push(format!(
                "  {slug}  no install recorded for this binding since the record was last written — the next daemon start writes it ← {}",
                path_in(&b.repo_path).display()
            ));
        }
    }
    out
}

/// What the last orientation write did in each bound checkout. One that could
/// not be converted is named with why, never left out.
pub(crate) fn orientation_lines(
    dir: Option<&std::path::Path>,
    cfg: &Config,
    now: i64,
) -> Vec<String> {
    use runner_workspace::orientation_record::{self, Read};
    let Some(dir) = dir else {
        return vec![
            "orient     no config directory resolves on this box, so no orientation record can be read"
                .into(),
        ];
    };
    let path = orientation_record::record_path(dir);
    let entries = match orientation_record::read(dir) {
        Read::Unreadable(why) => {
            return vec![format!(
                "orient     UNREADABLE — {why}, so which checkouts carry this build's orientation cannot be said"
            )]
        }
        Read::Absent => {
            let mut out = vec![format!(
                "orient     no orientation record at {} — the daemon writes one at every start, and a daemon older than this build writes none, so whether each checkout was converted cannot be said",
                path.display()
            )];
            for (slug, b) in &cfg.bindings {
                out.push(format!("  {slug}  no orientation write recorded ← {}", b.repo_path.display()));
            }
            return out;
        }
        Read::Record(r) => r.entries,
    };
    let unconverted = entries.iter().filter(|e| !e.outcome.oriented()).count();
    let mut out = vec![if unconverted == 0 {
        format!(
            "orient     each bound checkout's orientation, as last written ← {}",
            path.display()
        )
    } else {
        format!(
            "orient     {unconverted} bound checkout(s) NOT carrying this build's orientation, named below ← {}",
            path.display()
        )
    }];
    for e in &entries {
        out.push(format!(
            "  {}  {} {} ago: {}",
            e.slug,
            e.point.word(),
            span(now.saturating_sub(e.at_ms).max(0)),
            e.outcome.says(&e.path, &e.build)
        ));
    }
    out
}

/// A duration a person reads without arithmetic. The stamps this replaced were
/// `epoch+1789906979s`, which states a window in a unit nobody carries.
fn span(ms: i64) -> String {
    let secs = ms / 1000;
    if secs < 60 {
        return format!("{secs}s");
    }
    let mins = secs / 60;
    if mins < 60 {
        return format!("{mins}m");
    }
    let (hours, rest_mins) = (mins / 60, mins % 60);
    if hours < 48 {
        return if rest_mins == 0 {
            format!("{hours}h")
        } else {
            format!("{hours}h {rest_mins}m")
        };
    }
    let (days, rest_hours) = (hours / 24, hours % 24);
    if rest_hours == 0 {
        format!("{days}d")
    } else {
        format!("{days}d {rest_hours}h")
    }
}

#[cfg(test)]
mod orientation_tests {
    #[test]
    fn a_daemon_in_the_runners_service_is_named_so_and_one_in_a_scope_is_apart() {
        let inside =
            "0::/user.slice/user-1000.slice/user@1000.service/app.slice/forge-runner-dev.service\n";
        assert!(super::unit_of_cgroup(inside).contains("INSIDE the runner's own service"));
        let apart = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/run-r1.scope\n";
        let said = super::unit_of_cgroup(apart);
        assert!(said.contains("run-r1.scope") && said.contains("apart from"));
        let w: Vec<&[u8]> = vec![b"/x/claude", b"daemon", b"run"];
        assert!(super::is_claude_daemon(&w));
    }

    #[tokio::test]
    async fn status_shows_each_open_run_with_its_progress_and_last_activity_age() {
        let dir = std::env::temp_dir().join(format!(
            "forge-status-running-{}-{}",
            std::process::id(),
            runner_core::agent_activity::now_ms()
        ));
        let tree = dir.join("iss-72");
        std::fs::create_dir_all(&tree).unwrap();
        let git = |args: &[&str]| {
            assert!(std::process::Command::new("git")
                .arg("-C")
                .arg(&tree)
                .args(args)
                .env("GIT_AUTHOR_NAME", "t")
                .env("GIT_AUTHOR_EMAIL", "t@t")
                .env("GIT_COMMITTER_NAME", "t")
                .env("GIT_COMMITTER_EMAIL", "t@t")
                .status()
                .unwrap()
                .success());
        };
        git(&["init", "-q"]);
        std::fs::write(tree.join("a.rs"), "a").unwrap();
        git(&["add", "a.rs"]);
        git(&["commit", "-q", "-m", "a"]);
        std::fs::write(tree.join("b.rs"), "b").unwrap();
        let path = dir.join("ledger.sqlite");
        let cfg = Config::default();
        let now = runner_core::agent_activity::now_ms();
        let mut led = Ledger::open(&path).unwrap();
        assert_eq!(
            running_runs(&path, &cfg, now).await,
            ["running    no open run on this box"]
        );
        led.create_run_group(runner_core::ledger::NewRun {
            run_id: "0b8e7a52-3c4d-4e6f-8a1b-2c3d4e5f6a7b".into(),
            project_id: "proj-1".into(),
            master_session_id: "m".into(),
            worktree_path: tree.clone(),
            boot_id: "b".into(),
            issue_keys: vec!["ISS-72".into()],
            role: None,
            requirements: Vec::new(),
            request: None,
            name: None,
            worktree_origin: runner_core::ledger::TreeOrigin::Created,
            worktree_base: None,
            tree_project: None,
        })
        .unwrap();
        let now = runner_core::agent_activity::now_ms() + 1000;
        let lines = running_runs(&path, &cfg, now + 5 * 60_000).await;
        assert_eq!(lines[0], "running    1 open run(s)");
        assert!(lines[1].starts_with("  0b8e7a52  proj-1  ISS-72  1 commit(s) on no remote, 1 file(s) changed; last activity 5m ago ("), "{}", lines[1]);
        drop(led);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The count a start's re-arm leaves in the ledger is what `status` says,
    /// and a ledger with none says none rather than nothing.
    #[test]
    fn status_counts_the_releases_a_start_re_armed() {
        let dir = std::env::temp_dir().join(format!(
            "forge-status-rearm-{}-{}",
            std::process::id(),
            runner_core::agent_activity::now_ms()
        ));
        let path = dir.join("ledger.sqlite");
        let mut led = Ledger::open(&path).unwrap();
        assert_eq!(
            rearmed_line(&path).as_deref(),
            Some("releases   none re-armed at a daemon start")
        );
        led.create_run_group(runner_core::ledger::NewRun {
            run_id: "r1".into(),
            project_id: "proj-1".into(),
            master_session_id: "m".into(),
            worktree_path: "/w/iss-71".into(),
            boot_id: "b".into(),
            issue_keys: vec!["ISS-71".into()],
            role: None,
            requirements: Vec::new(),
            request: None,
            name: None,
            worktree_origin: runner_core::ledger::TreeOrigin::Created,
            worktree_base: None,
            tree_project: None,
        })
        .unwrap();
        let why = format!(
            "refusing to Abandon run r1: run r2 still holds /w/iss-71 {}",
            runner_core::ledger::RETIRED_HOLDER_REFUSAL
        );
        led.note_release_refusal("r1", &why, 1).unwrap();
        led.conclude_release_refusal("r1", 2, "recovery", &why)
            .unwrap();
        assert_eq!(led.rearm_retired_holder_refusals(3).unwrap().len(), 1);
        let line = rearmed_line(&path).unwrap();
        assert!(line.starts_with("releases   1 given up on"), "{line}");
        assert!(rearmed_line(&dir.join("absent.sqlite")).is_none());
        // Windows refuses to delete a file a handle still holds open.
        drop(led);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    use super::*;
    use runner_workspace::orientation_record::{record, Entry, Merge, Outcome, Point};
    use std::path::Path;

    #[test]
    fn a_checkout_not_converted_is_named_with_why_and_counted_in_the_header() {
        let dir = std::env::temp_dir().join(format!("forge-status-orient-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let refused = Outcome::Refused {
            detail: "PROVISION_WOULD_REWRITE_TRACKED: CLAUDE.local.md is committed".into(),
        };
        record(
            &dir,
            vec![
                Entry::now("hop", Path::new("/w/hop"), Point::Start, refused),
                Entry::now("epod", Path::new("/w/epod"), Point::Start, Outcome::Current),
            ],
            Merge::Upsert,
        )
        .unwrap();
        let now = runner_core::agent_activity::now_ms();
        let lines = orientation_lines(Some(&dir), &Config::default(), now);
        assert!(
            lines[0].contains("1 bound checkout(s) NOT carrying"),
            "{lines:?}"
        );
        assert!(
            lines.iter().any(|l| l.contains("hop")
                && l.contains("NOT CONVERTED")
                && l.contains("PROVISION_WOULD_REWRITE_TRACKED")
                && l.contains("/w/hop")),
            "{lines:?}"
        );
        assert!(
            lines
                .iter()
                .any(|l| l.contains("epod") && l.contains("wrote nothing")),
            "{lines:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
