//! Watch only: the box never starts, restarts, ends or types into an adopted session.

use anyhow::bail;
use clap::{Args as ClapArgs, Subcommand};
use runner_core::ledger::Ledger;
use runner_daemon::adopted::{self, AdoptRequest};
use runner_workspace::adopted_pane::SystemTmux;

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
    #[command(about = "The sessions this box watches")]
    List,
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
        Command::List => {
            let rows = ledger()?.adopted_sessions()?;
            if rows.is_empty() {
                println!("this box watches no adopted session");
            }
            for row in rows {
                let released = if row.released_at.is_some() {
                    " (released, core not yet told)"
                } else {
                    ""
                };
                println!(
                    "{}\t{}\t{}\t{}{released}",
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
