//! `forge-runner` — CLI entry point. Thin: parses args and hands off to the
//! `forge-runner-core` lib.

mod cmd;

use clap::{Parser, Subcommand};

#[derive(Parser)]
// `version` is the RELEASED identity, not Cargo's: the version the release tag
// carried plus the commit it was built from. A person reading a box back, and core
// comparing one against `main`, are looking at the same two values.
#[command(
    name = "forge-runner",
    version = runner_update::VERSION_LINE,
    about = "Lightweight broker between Forge core and local runners (Claude Code CLI)."
)]
struct Cli {
    /// Override the core URL (otherwise: config, then baked-in default).
    #[arg(long, global = true)]
    core_url: Option<String>,

    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Call any Forge REST endpoint with a personal access token (`gh api` shaped).
    Api(cmd::api::Args),
    /// Sign in as one testing actor and write only the session (a curl header file and a Playwright
    /// storage state); prints their paths, never a value.
    #[command(name = "judge-login")]
    JudgeLogin(cmd::judge_login::Args),
    #[command(name = "judge-exec")]
    JudgeExec(cmd::judge_login::exec::Args),
    #[command(
        name = "judge-check",
        about = "Sign in as every actor of each held testing profile with each client a judge uses, and make one authenticated request with each; exits 1 where any is refused. Prints no value."
    )]
    JudgeCheck(cmd::judge_login::check::Args),
    #[command(
        about = "Call one tool of a project's relayed MCP server with this pane's own relay ticket, an argument of any size read from a file (`-f bundle=@dist/admin.js`); no tool lists the tools."
    )]
    Relay(cmd::relay::Args),
    /// Pair this device with Forge via browser approval (OAuth device flow).
    Login(cmd::login::Args),
    /// Bind a project slug to a local repo path.
    Bind(cmd::bind::Args),
    /// Forge Boxes: drive one through core (`box act`), and this device's box setup and doctor.
    Box(cmd::forge_box::Args),
    /// Run the runner daemon (connect, register, accept jobs).
    Start(cmd::start::Args),
    /// Show connection + runner status.
    Status(cmd::status::Args),
    /// Say where this box's runner log is read.
    Logs(cmd::logs::Args),
    /// Inspect or edit local config.
    Config(cmd::config::Args),
    /// Which MCP connectors a session on this box carries: read the policy, set the runner's.
    Connectors(cmd::connectors::Args),
    /// Diagnose the environment (claude CLI, git, cred store, core reachability).
    Doctor(cmd::doctor::Args),
    /// git credential helper: hand git a GitHub App token for one repository. `probe` is the way to
    /// check it by hand (no password printed); `get` prints the secret to git.
    #[command(name = "git-credential")]
    GitCredential(cmd::git_credential::Args),
    /// Report a Claude Code hook event from inside a pane this daemon spawned, or one it adopted.
    Hook(cmd::hook::Args),
    /// Answer a pane's `PreToolUse`: has the work it is handing out been declared?
    Gate(cmd::gate::Args),
    /// Install/uninstall the OS service (systemd/launchd).
    Service(cmd::service::Args),
    /// Take this box from installed to running work: pair, bind, service, doctor.
    Setup(cmd::setup::Args),
    /// Declare what a master is about to hand a subagent, and close it after.
    Run(cmd::run::Args),
    /// List runners registered for this device.
    Runners(cmd::runners::Args),
    /// Look at, talk to, stand down and end this box's resident masters.
    Master(cmd::master::Args),
    #[command(about = "Watch a Claude Code session this box did not start (adopt, release, list)")]
    Session(cmd::session::Args),
    #[command(
        about = "Register an agent session that is not Claude Code, and look one up (register, list, show, forget)"
    )]
    Agent(cmd::agent::Args),
    /// Open a channel's room agent live.
    Chat(cmd::chat::Args),
    /// The Claude Code version this box runs: install one, and adopt it only on a passing canary.
    Claude(cmd::claude::Args),
    /// Ask a person on this box's pairing, and read the answer back.
    Question(cmd::question::Args),
    /// Report to Forge what a release's commit range ships, from the checkout that cut it.
    Release(cmd::release::Args),
    #[command(
        about = "Read a Google Sheet a person linked, through the project's Google binding (read-only)."
    )]
    Sheet(cmd::sheet::Args),
    /// Pull the latest skills and write the orientation core serves into bound checkouts now (on-demand, one-shot).
    Sync(cmd::sync::Args),
    /// Check for a newer release and self-update.
    Update(cmd::update::Args),
    /// Inside a confined chat session's sandbox: carry its proxy port to the runner's egress.
    #[command(name = "egress-bridge", hide = true)]
    EgressBridge(cmd::egress_bridge::Args),
    /// Inside an owner-mode channel agent's sandbox: run `gh` holding a token for its own repository.
    #[command(name = "session-gh", hide = true)]
    SessionGh(cmd::session_gh::Args),
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    // `--version` answers for this file, and its stdout stays exactly what
    // clap prints because something may parse it. Where a live daemon serves
    // another build, that is said on stderr beside it (ISS-1223).
    let cli = match Cli::try_parse() {
        Ok(cli) => cli,
        Err(e) if e.kind() == clap::error::ErrorKind::DisplayVersion => {
            e.print()?;
            if let Some(note) = cmd::status::version_note() {
                eprintln!("{note}");
            }
            return Ok(());
        }
        Err(e) => e.exit(),
    };
    let ctx = cmd::Ctx {
        core_url_override: cli.core_url,
    };

    match cli.command {
        Command::Api(a) => cmd::api::run(ctx, a).await,
        Command::JudgeLogin(a) => cmd::judge_login::run(ctx, a).await,
        Command::JudgeExec(a) => cmd::judge_login::exec::run(ctx, a).await,
        Command::JudgeCheck(a) => cmd::judge_login::check::run(ctx, a).await,
        Command::Login(a) => cmd::login::run(ctx, a).await,
        Command::Relay(a) => cmd::relay::run(ctx, a).await,
        Command::Bind(a) => cmd::bind::run(ctx, a).await,
        Command::Box(a) => cmd::forge_box::run(ctx, a).await,
        Command::Start(a) => cmd::start::run(ctx, a).await,
        Command::Status(a) => cmd::status::run(ctx, a).await,
        Command::Logs(a) => cmd::logs::run(ctx, a).await,
        Command::Config(a) => cmd::config::run(ctx, a).await,
        Command::Connectors(a) => cmd::connectors::run(ctx, a).await,
        Command::Doctor(a) => cmd::doctor::run(ctx, a).await,
        Command::GitCredential(a) => cmd::git_credential::run(ctx, a).await,
        Command::Hook(a) => {
            cmd::hook::run(ctx, a).await;
            Ok(())
        }
        Command::Gate(a) => {
            cmd::gate::run(a).await;
            Ok(())
        }
        Command::Service(a) => cmd::service::run(ctx, a).await,
        Command::Setup(a) => cmd::setup::run(ctx, a).await,
        Command::Run(a) => cmd::run::run(ctx, a).await,
        Command::Runners(a) => cmd::runners::run(ctx, a).await,
        Command::Master(a) => cmd::master::run(ctx, a).await,
        Command::Session(a) => cmd::session::run(ctx, a).await,
        Command::Agent(a) => cmd::agent::run(ctx, a).await,
        Command::Chat(a) => cmd::chat::run(a).await,
        Command::Claude(a) => cmd::claude::run(a).await,
        Command::Question(a) => cmd::question::run(ctx, a).await,
        Command::Release(a) => cmd::release::run(ctx, a).await,
        Command::Sheet(a) => cmd::sheet::run(ctx, a).await,
        Command::Sync(a) => cmd::sync::run(ctx, a).await,
        Command::Update(a) => cmd::update::run(ctx, a).await,
        Command::EgressBridge(a) => cmd::egress_bridge::run(a).await,
        Command::SessionGh(a) => cmd::session_gh::run(ctx, a).await,
    }
}
