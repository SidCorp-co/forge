//! An agent session that is not Claude Code, registered once by its owner (ISS-2414): the box then
//! reads its own files each look and keeps its record on Forge current. It never runs, restarts or
//! deletes the session.

use std::path::{Path, PathBuf};

use anyhow::bail;
use clap::{Args as ClapArgs, Subcommand};
use runner_core::agent_activity::now_ms;
use runner_core::ledger::{Ledger, Registered};
use runner_daemon::registered;
use runner_platform::config::Config;
use runner_platform::cred_store;
use runner_transport::{registered_agents, CoreClient};

use super::Ctx;

#[derive(ClapArgs)]
pub struct Args {
    #[command(subcommand)]
    pub cmd: Command,
}

#[derive(Subcommand)]
pub enum Command {
    #[command(
        about = "Register an agent session that is not Claude Code (a Codex conversation a script resumes per call)"
    )]
    Register(RegisterArgs),
    #[command(about = "The sessions this box registered, each with its state and last turn")]
    List(ListArgs),
    #[command(
        about = "One registered session: who it is, whom it serves, its last turn and state"
    )]
    Show(NameArgs),
    #[command(
        about = "Drop a registration here and on Forge; the session and its files are not touched"
    )]
    Forget(NameArgs),
}

#[derive(ClapArgs)]
pub struct RegisterArgs {
    #[arg(
        long,
        help = "The name it is looked up by (lower-case letters, digits, - and _)"
    )]
    pub name: String,
    #[arg(long, help = "The slug of the project it serves")]
    pub project: String,
    #[arg(
        long,
        help = "Whom it serves and who is told when it goes stale or gone: master or owner"
    )]
    pub manager: String,
    #[arg(
        long,
        default_value = "codex",
        help = "The program it runs; codex is the one read today"
    )]
    pub program: String,
    #[arg(long, help = "The file its wrapper keeps the session id in")]
    pub session_id_file: PathBuf,
    #[arg(
        long,
        help = "The wrapper's markdown log, `### <YYYY-MM-DD HH:MM:SSZ> — <who>` per call; a heading ending `(error)` is a failed call"
    )]
    pub caller_log: Option<PathBuf>,
    #[arg(
        long,
        help = "Where Codex keeps its sessions folder; $CODEX_HOME or ~/.codex when not given"
    )]
    pub codex_home: Option<PathBuf>,
    #[arg(
        long,
        default_value_t = 60,
        help = "Minutes a started turn's transcript may stay quiet before the session reads stale"
    )]
    pub stale_after: u32,
}

#[derive(ClapArgs)]
pub struct ListArgs {
    #[arg(long, help = "Only the sessions serving this project slug")]
    pub project: Option<String>,
}

#[derive(ClapArgs)]
pub struct NameArgs {
    #[arg(help = "The registered session's name")]
    pub name: String,
}

fn ledger() -> anyhow::Result<Ledger> {
    Ok(Ledger::open(&Ledger::default_path()?)?)
}

fn core(ctx: &Ctx) -> anyhow::Result<CoreClient> {
    let cfg = Config::load()?;
    let (Some(url), Some(token)) = (ctx.resolve_core_url(&cfg), cred_store::load_device_token()?)
    else {
        bail!("this box is not logged in, so Forge cannot hold the record; run `forge-runner login` first, nothing was recorded");
    };
    Ok(CoreClient::new(url, token))
}

fn absolute(flag: &str, p: &Path) -> anyhow::Result<String> {
    let full = std::path::absolute(p)?;
    if !full.is_file() {
        bail!(
            "AGENT_PATH_NOT_FOUND: `{flag} {}` names no file on this box; nothing was recorded",
            full.display()
        );
    }
    Ok(full.display().to_string())
}

fn codex_home(given: Option<&Path>) -> anyhow::Result<String> {
    let home = match given {
        Some(p) => std::path::absolute(p)?,
        None => match std::env::var_os("CODEX_HOME") {
            Some(h) => PathBuf::from(h),
            None => dirs_home()?.join(".codex"),
        },
    };
    if !home.join("sessions").is_dir() {
        bail!(
            "AGENT_CODEX_HOME_NOT_FOUND: {} holds no sessions folder; name where Codex keeps it with --codex-home, nothing was recorded",
            home.display()
        );
    }
    Ok(home.display().to_string())
}

fn dirs_home() -> anyhow::Result<PathBuf> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| anyhow::anyhow!("HOME is not set; name --codex-home"))
}

fn print(r: &Registered, seen: &runner_workspace::codex_session::Seen) {
    println!(
        "{} ({}) serves the {} of {}",
        r.name, r.program, r.manager, r.project
    );
    println!(
        "  state: {}{}",
        seen.state,
        seen.reason
            .as_deref()
            .map(|w| format!(" — {w}"))
            .unwrap_or_default()
    );
    match &seen.last_turn {
        Some(t) => println!(
            "  last turn: {} by {}{}",
            runner_workspace::codex_session::iso_of(t.at_ms),
            t.by.as_deref().unwrap_or("someone unnamed"),
            t.summary
                .as_deref()
                .map(|s| format!(": {s}"))
                .unwrap_or_default()
        ),
        None => println!("  last turn: none yet"),
    }
    println!(
        "  session id: {} (in {})",
        seen.session_id.as_deref().unwrap_or("none"),
        r.session_id_file
    );
    if let Some(t) = &seen.transcript {
        println!("  transcript: {}", t.display());
    }
}

async fn register(ctx: &Ctx, a: RegisterArgs) -> anyhow::Result<()> {
    if !["master", "owner"].contains(&a.manager.as_str()) {
        bail!(
            "AGENT_MANAGER_INVALID: `--manager {}` is master or owner; nothing was recorded",
            a.manager
        );
    }
    if a.program != "codex" {
        bail!(
            "AGENT_PROGRAM_UNREAD: `--program {}` is not one this box can read (codex); a Claude Code session is watched with `forge-runner session adopt`, nothing was recorded",
            a.program
        );
    }
    let row = Registered {
        name: a.name.clone(),
        project: a.project.clone(),
        manager: a.manager.clone(),
        program: a.program.clone(),
        session_id_file: absolute("--session-id-file", &a.session_id_file)?,
        caller_log: a
            .caller_log
            .as_deref()
            .map(|p| absolute("--caller-log", p))
            .transpose()?,
        codex_home: codex_home(a.codex_home.as_deref())?,
        stale_after_ms: i64::from(a.stale_after.max(1)) * 60_000,
        registered_at: now_ms(),
    };
    let seen = registered::look(&row, None, now_ms());
    // Forge refuses an unknown project or a name another box holds before the box keeps anything
    registered_agents::report(&core(ctx)?, &[registered::report_of(&row, &seen)])
        .await
        .map_err(|e| anyhow::anyhow!("{e}; nothing was recorded"))?;
    ledger()?.register_agent(&row)?;
    println!(
        "registered `{}`; Forge holds its record, and this box keeps it current each look:",
        row.name
    );
    print(&row, &seen);
    println!(
        "nothing runs, restarts or deletes the session from here; `forge-runner agent forget {}` ends the registration",
        row.name
    );
    Ok(())
}

pub async fn run(ctx: Ctx, args: Args) -> anyhow::Result<()> {
    match args.cmd {
        Command::Register(a) => register(&ctx, a).await,
        Command::List(l) => {
            let rows: Vec<Registered> = ledger()?
                .registered_agents()?
                .into_iter()
                .filter(|r| l.project.as_ref().is_none_or(|p| *p == r.project))
                .collect();
            if rows.is_empty() {
                println!(
                    "this box holds no registered session{}",
                    l.project.map(|p| format!(" for {p}")).unwrap_or_default()
                );
            }
            for r in rows {
                print(&r, &registered::look(&r, None, now_ms()));
            }
            Ok(())
        }
        Command::Show(n) => {
            let Some(r) = ledger()?
                .registered_agents()?
                .into_iter()
                .find(|r| r.name == n.name)
            else {
                bail!(
                    "AGENT_NOT_REGISTERED: this box registered no session named `{}`; `forge-runner agent list` names the ones it did",
                    n.name
                );
            };
            print(&r, &registered::look(&r, None, now_ms()));
            Ok(())
        }
        Command::Forget(n) => {
            let led = ledger()?;
            if !led.registered_agents()?.iter().any(|r| r.name == n.name) {
                bail!(
                    "AGENT_NOT_REGISTERED: this box registered no session named `{}`; `forge-runner agent list` names the ones it did",
                    n.name
                );
            }
            registered_agents::forget(&core(&ctx)?, &n.name).await?;
            led.forget_agent(&n.name)?;
            println!("forgot `{}`: Forge and this box no longer hold its record; the session and its files are as they were", n.name);
            Ok(())
        }
    }
}
