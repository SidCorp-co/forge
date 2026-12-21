//! `forge-runner connectors` — which MCP connectors a session on this box carries (REQ-142).
//!
//! `show` prints what a person needs to answer "why does (or doesn't) this pane have X": the
//! connectors this box knows, the runner's policy, each bound project's own policy as core serves
//! it, the effective list per project and the last placement's record. `set` writes the runner's
//! policy into `config.toml`, refusing a malformed one or a name this box does not know before it
//! writes.

use clap::{Args as ClapArgs, Subcommand};
use runner_platform::config::Config;
use runner_platform::connector_policy::{self, ConnectorPolicy, Source};
use runner_platform::cred_store;
use runner_transport::{runners, CoreClient};
use runner_workspace::connectors::{self, ClaudeHome};

use super::Ctx;

#[derive(ClapArgs)]
pub struct Args {
    #[command(subcommand)]
    pub action: Option<Action>,
}

#[derive(Subcommand)]
pub enum Action {
    /// Known connectors, the runner policy, each project's policy and what is switched off (default).
    Show {
        /// Only this bound project (slug).
        #[arg(long)]
        project: Option<String>,
    },
    /// Set this runner's policy in config.toml. An entry is an exact connector name or a pattern
    /// with `*`. `--deny` alone switches those off; `--allow` alone keeps only those on.
    Set {
        /// Connectors that stay on; everything else known goes off.
        #[arg(long, value_delimiter = ',')]
        allow: Option<Vec<String>>,
        /// Connectors that go off.
        #[arg(long, value_delimiter = ',')]
        deny: Option<Vec<String>>,
        /// Remove the runner policy, so the built-in default applies again.
        #[arg(long, conflicts_with_all = ["allow", "deny"])]
        reset: bool,
    },
}

pub async fn run(ctx: Ctx, args: Args) -> anyhow::Result<()> {
    let home = ClaudeHome::from_env()
        .ok_or_else(|| anyhow::anyhow!("cannot resolve the Claude config directory"))?;
    match args.action.unwrap_or(Action::Show { project: None }) {
        Action::Show { project } => show(&ctx, &home, project.as_deref()).await,
        Action::Set { allow, deny, reset } => set(&home, allow, deny, reset),
    }
}

fn set(
    home: &ClaudeHome,
    allow: Option<Vec<String>>,
    deny: Option<Vec<String>>,
    reset: bool,
) -> anyhow::Result<()> {
    let mut cfg = Config::load()?;
    if reset {
        cfg.connectors = None;
    } else {
        if allow.is_none() && deny.is_none() {
            anyhow::bail!(
                "nothing to set: give --allow and/or --deny (`--deny ''` is not a list; use --reset to go back to the built-in default)"
            );
        }
        let policy = ConnectorPolicy { allow, deny };
        policy
            .check_shape()
            .map_err(|e| anyhow::anyhow!("not saved: {e}"))?;
        policy
            .check_known(&connectors::known(home))
            .map_err(|e| anyhow::anyhow!("not saved: {e}"))?;
        cfg.connectors = Some(policy);
    }
    cfg.save()?;
    println!("✔ saved {}", Config::path()?.display());
    println!("  it applies to the next pane or run placed on this box; nothing to restart");
    Ok(())
}

async fn show(ctx: &Ctx, home: &ClaudeHome, only: Option<&str>) -> anyhow::Result<()> {
    let cfg = Config::load()?;
    let known = connectors::known(home);
    println!("Known connectors on this box ({}):", known.len());
    for k in &known {
        println!("  {k}");
    }
    println!();
    match &cfg.connectors {
        Some(p) => println!(
            "Runner policy ([connectors] in config.toml):\n{}",
            pretty(p)
        ),
        None => println!(
            "Runner policy: none set; the built-in default applies:\n{}",
            pretty(&connector_policy::builtin_default())
        ),
    }
    let served = match (ctx.resolve_core_url(&cfg), cred_store::load_device_token()?) {
        (Some(url), Some(token)) => runners::list_me(&CoreClient::new(url, token)).await.ok(),
        _ => None,
    };
    let Some(served) = served else {
        println!("\nProject policies were not read: not logged in, or core did not answer.");
        return Ok(());
    };
    let record_dir = runner_platform::config::config_dir();
    for r in served.iter().filter(|r| only.is_none_or(|o| o == r.slug)) {
        println!("\nProject {}:", r.slug);
        match r.connector_policy.as_ref().filter(|v| !v.is_null()) {
            Some(v) => println!("  project policy: {v}"),
            None => println!("  project policy: none declared"),
        }
        let (source, resolved) =
            connectors::resolve(home, r.connector_policy.as_ref(), cfg.connectors.as_ref());
        println!("  in force: {}", source_says(source));
        match resolved {
            Ok((_, off)) if off.is_empty() => println!("  switched off: nothing"),
            Ok((_, off)) => println!("  switched off ({}): {}", off.len(), off.join(", ")),
            Err(why) => println!("  REFUSED, nothing would be written: {why}"),
        }
        if let Some(rec) = record_dir
            .as_deref()
            .and_then(|d| connectors::recorded(d, &r.slug))
        {
            println!("  last placement: {rec}");
        } else {
            println!("  last placement: none on this box yet");
        }
    }
    Ok(())
}

fn source_says(s: Source) -> &'static str {
    s.says()
}

fn pretty(p: &ConnectorPolicy) -> String {
    let mut out = String::new();
    for (field, list) in [("allow", &p.allow), ("deny", &p.deny)] {
        if let Some(list) = list {
            out.push_str(&format!(
                "  {field}: {}\n",
                if list.is_empty() {
                    "(none)".into()
                } else {
                    list.join(", ")
                }
            ));
        }
    }
    out.trim_end().to_string()
}
