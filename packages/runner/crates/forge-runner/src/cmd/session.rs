//! An adopted session is watched only, until `manage --confirm` opts it in (ISS-2408).

use anyhow::bail;
use clap::{Args as ClapArgs, Subcommand};
use runner_core::ledger::Ledger;
use runner_core::ledger::{AdoptRefusal, Managed};
use runner_daemon::adopted::managed::ANSWERABLE;
use runner_daemon::adopted::{self, AdoptRequest};
use runner_workspace::adopted_pane::SystemTmux;
use runner_workspace::adopted_transcript::Seat;

use super::Ctx;

#[derive(ClapArgs)]
pub struct Args {
    #[command(subcommand)]
    pub cmd: Command,
}

#[derive(Subcommand)]
pub enum Command {
    #[command(
        about = "Watch an existing Claude Code session in a tmux pane, read-only: its health reaches Forge"
    )]
    Adopt(AdoptArgs),
    #[command(about = "End the watch over an adopted session; the session itself is not touched")]
    Release(ReleaseArgs),
    #[command(about = "The sessions this box watches, each watch or managed")]
    List,
    #[command(
        about = "Opt one watched session in: alert its holder on a stop, restart it when it is gone"
    )]
    Manage(ManageArgs),
    #[command(about = "Put a managed session back to watch only")]
    Watch(ReleaseArgs),
}

#[derive(ClapArgs)]
pub struct AdoptArgs {
    #[arg(
        long,
        help = "The tmux socket the session runs on: a `tmux -L` name, or a socket path"
    )]
    pub socket: String,
    #[arg(long, help = "The tmux session, or `session:window.pane`")]
    pub target: String,
    #[arg(
        long,
        help = "The name the session is shown by on Forge, and the one `release` takes"
    )]
    pub name: String,
    #[arg(long, help = "What the session is for (e.g. ops, dispatcher)")]
    pub role: String,
}

#[derive(ClapArgs)]
pub struct ManageArgs {
    #[arg(help = "The adopted session's name")]
    pub name: String,
    #[arg(
        long,
        help = "The slug of the project whose agent seats are told of its stops"
    )]
    pub holder: String,
    #[arg(
        long,
        default_value_t = 10,
        help = "Minutes a stop stands before the holder is told"
    )]
    pub alert_after: u32,
    #[arg(
        long = "answer",
        help = "kind=Option: answer this dialog kind with the option that starts so (account_switch, usage_limit, development_channels); repeatable"
    )]
    pub answers: Vec<String>,
    #[arg(long, help = "Store it; without this the launch is only shown")]
    pub confirm: bool,
}

fn answers(given: &[String]) -> anyhow::Result<Vec<(String, String)>> {
    given
        .iter()
        .map(|a| match a.split_once('=') {
            Some((kind, option)) if ANSWERABLE.contains(&kind) && !option.trim().is_empty() => {
                Ok((kind.to_string(), option.trim().to_string()))
            }
            _ => bail!(
                "ADOPT_ANSWER_INVALID: `--answer {a}` is kind=Option with kind one of {}; any other dialog is only alerted, nothing was changed",
                ANSWERABLE.join(", ")
            ),
        })
        .collect()
}

fn manage(led: &Ledger, args: &ManageArgs) -> anyhow::Result<()> {
    let allow = answers(&args.answers)?;
    let Some(row) = led
        .adopted_sessions()?
        .into_iter()
        .find(|r| r.name == args.name && r.released_at.is_none())
    else {
        bail!(
            "{}",
            AdoptRefusal::NotAdopted {
                name: args.name.clone()
            }
        );
    };
    if args.holder.trim().is_empty() {
        bail!("ADOPT_HOLDER_REQUIRED: `--holder` names a project by its slug, nothing was changed");
    }
    let spec = match adopted::capture_launch(led, &Seat::system(), &row) {
        Ok(spec) => spec,
        Err(why) => bail!(
            "ADOPT_LAUNCH_NOT_CAPTURED: {why}; `{}` stays watch only",
            row.name
        ),
    };
    println!(
        "a restart of `{}` would run:\n{}",
        row.name,
        spec.describe()
    );
    if !args.confirm {
        println!("nothing was changed; run it again with --confirm to manage this session");
        return Ok(());
    }
    led.manage(
        &row.name,
        &Managed {
            holder: args.holder.trim().to_string(),
            alert_after_ms: i64::from(args.alert_after) * 60_000,
            answers: allow,
        },
    )?;
    println!(
        "`{}` is managed: a stop standing {} minute(s) is raised to {}, and it is restarted when gone; `forge-runner session watch {}` ends that",
        row.name, args.alert_after, args.holder, row.name
    );
    Ok(())
}

#[derive(ClapArgs)]
pub struct ReleaseArgs {
    #[arg(help = "The adopted session's name")]
    pub name: String,
}

fn ledger() -> anyhow::Result<Ledger> {
    let path = Ledger::default_path()?;
    Ok(Ledger::open(&path)?)
}

/// The settings' hooks are what lets the session's own events reach the daemon.
fn hooks_in(folder: &str) -> bool {
    std::fs::read_to_string(std::path::Path::new(folder).join(".claude/settings.local.json"))
        .is_ok_and(|s| s.contains(" hook --event "))
}

pub async fn run(_ctx: Ctx, args: Args) -> anyhow::Result<()> {
    match args.cmd {
        Command::Adopt(a) => {
            let mut led = ledger()?;
            let req = AdoptRequest {
                socket: &a.socket,
                target: &a.target,
                name: &a.name,
                role: &a.role,
            };
            match adopted::adopt(&mut led, &SystemTmux, &req).await? {
                Ok(row) => {
                    println!(
                        "adopted `{}` ({}): pane {} of tmux session `{}` in {}",
                        row.name, row.role, row.pane_id, row.session, row.folder
                    );
                    println!("open it: {}", row.attach_command());
                    match adopted::capture_launch(&led, &Seat::system(), &row) {
                        Ok(spec) => println!(
                            "its launch, kept for `session manage`:\n{}",
                            spec.describe()
                        ),
                        Err(why) => {
                            println!("its launch is not stored ({why}), so it cannot be managed")
                        }
                    }
                    println!(
                        "watch only: this box reads its pane and hooks and never types into, restarts or ends it; `forge-runner session release {}` ends the watch",
                        row.name
                    );
                    if !hooks_in(&row.folder) {
                        println!(
                            "its folder's .claude/settings.local.json carries no `forge-runner hook` entries, so only its pane is read until the session starts with them"
                        );
                    }
                    Ok(())
                }
                Err(refusal) => bail!("{refusal}"),
            }
        }
        Command::Release(r) => match ledger()?.release_adopted(&r.name)? {
            Ok(row) => {
                println!(
                    "released `{}`: the watch ends and the session is left as it is; Forge reads it released at the box's next look",
                    row.name
                );
                Ok(())
            }
            Err(refusal) => bail!("{refusal}"),
        },
        Command::Manage(a) => manage(&ledger()?, &a),
        Command::Watch(a) => {
            ledger()?.unmanage(&a.name)?;
            println!(
                "`{}` is watch only: this box never types into, restarts or ends it",
                a.name
            );
            Ok(())
        }
        Command::List => {
            let led = ledger()?;
            let rows = led.adopted_sessions()?;
            if rows.is_empty() {
                println!("this box watches no adopted session");
            }
            for row in rows {
                let released = if row.released_at.is_some() {
                    " (released, core not yet told)"
                } else {
                    ""
                };
                let level = if led.managed(&row.name)?.is_some() {
                    "managed"
                } else {
                    "watch"
                };
                println!(
                    "{}\t{level}\t{}\t{}\t{}{released}",
                    row.name,
                    row.role,
                    row.folder,
                    row.attach_command()
                );
            }
            Ok(())
        }
    }
}
