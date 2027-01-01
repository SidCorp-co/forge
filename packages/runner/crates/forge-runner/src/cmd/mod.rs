pub mod agent;
pub mod answers;
pub mod api;
pub mod bind;
pub mod chat;
pub mod claude;
pub mod config;
pub mod connectors;
pub mod doctor;
mod doctor_plugins;
mod doctor_repo_mcp;
pub mod egress_bridge;
pub mod forge_box;
mod forge_box_setup;
pub mod gate;
pub mod git_credential;
pub mod hook;
pub mod judge_login;
pub mod login;
pub mod logs;
pub mod master;
mod pane_seat;
pub mod question;
pub mod relay;
pub mod release;
pub mod run;
pub mod runners;
pub mod service;
pub mod session;
pub mod session_gh;
pub mod setup;
pub mod sheet;
pub mod start;
pub mod status;
pub mod sync;
pub mod update;

use runner_platform::config::Config;

/// Shared context handed to every subcommand.
pub struct Ctx {
    pub core_url_override: Option<String>,
}

impl Ctx {
    /// Effective core URL: `--core-url` flag > config > baked-in default.
    pub fn resolve_core_url(&self, cfg: &Config) -> Option<String> {
        self.core_url_override
            .clone()
            .or_else(|| cfg.core_url.clone())
            .or_else(|| option_env!("FORGE_DEFAULT_CORE_URL").map(str::to_string))
    }
}

/// Print a friendly placeholder for a not-yet-implemented command.
pub fn stub(command: &str, milestone: &str) -> anyhow::Result<()> {
    println!("⏳ `{command}` is not implemented yet — planned for {milestone}.");
    Ok(())
}
