use clap::{Args as ClapArgs, Subcommand};
use runner_platform::config::Config;

use super::Ctx;

#[derive(ClapArgs)]
pub struct Args {
    #[command(subcommand)]
    pub action: Option<Action>,
}

#[derive(Subcommand)]
pub enum Action {
    /// Print the full config (default).
    Show,
    /// Print the config file path.
    Path,
    /// Set a config value: `core-url`, `projects-root`, `update.auto`,
    /// `update.manifest-url`, `skills.auto_pull`, `plugins.enabled`,
    /// `plugins.marketplace-repo`, `plugins.plugin-names`, `plugins.master-plugins`, `plugins.checkout` or `plugins.ref`.
    /// An empty value for the last two removes the key.
    Set { key: String, value: String },
}

pub async fn run(_ctx: Ctx, args: Args) -> anyhow::Result<()> {
    match args.action.unwrap_or(Action::Show) {
        Action::Show => {
            let cfg = Config::load()?;
            print!("{}", toml::to_string_pretty(&cfg)?);
        }
        Action::Path => println!("{}", Config::path()?.display()),
        Action::Set { key, value } => {
            let mut cfg = Config::load()?;
            match key.as_str() {
                "core-url" | "core_url" => cfg.core_url = Some(value),
                "projects-root" | "projects_root" => cfg.projects_root = Some(value.into()),
                // ISS-392 — flip auto-update without hand-editing TOML.
                "update.auto" | "update-auto" => {
                    cfg.update.auto = value.parse::<bool>().map_err(|_| {
                        anyhow::anyhow!("`update.auto` expects `true` or `false`, got `{value}`")
                    })?;
                }
                "update.manifest-url" | "update.manifest_url" => {
                    cfg.update.manifest_url = Some(value);
                }
                // ISS-736 — canary gate for background skill auto-pull.
                "skills.auto_pull" | "skills.auto-pull" => {
                    cfg.skills.auto_pull = value.parse::<bool>().map_err(|_| {
                        anyhow::anyhow!(
                            "`skills.auto_pull` expects `true` or `false`, got `{value}`"
                        )
                    })?;
                }
                // The driver skill reaches a device through this plugin, so
                // the three keys that decide which one it installs are
                // settable without hand-editing TOML.
                "plugins.enabled" | "plugins-enabled" => {
                    cfg.plugins.enabled = value.parse::<bool>().map_err(|_| {
                        anyhow::anyhow!("`plugins.enabled` expects `true` or `false`, got `{value}`")
                    })?;
                }
                "plugins.marketplace-repo" | "plugins.marketplace_repo" => {
                    cfg.plugins.marketplace_repo = Some(value);
                }
                "plugins.plugin-names" | "plugins.plugin_names" => {
                    cfg.plugins.plugin_names = value
                        .split(',')
                        .map(str::trim)
                        .filter(|n| !n.is_empty())
                        .map(str::to_string)
                        .collect();
                }
                "plugins.master-plugins" | "plugins.master_plugins" => {
                    cfg.plugins.master_plugins = value
                        .split(',')
                        .map(str::trim)
                        .filter(|n| !n.is_empty())
                        .map(str::to_string)
                        .collect();
                }
                // which plugin checkout this runner's panes load, refused below before it is saved
                "plugins.checkout" => cfg.plugins.checkout = Some(value).filter(|v| !v.is_empty()).map(Into::into),
                "plugins.ref" => cfg.plugins.git_ref = Some(value).filter(|v| !v.is_empty()),
                // The pin a passing `forge-runner claude canary` moves; set by hand only to name
                // the version a canary already passed on this box (ISS-1268 C1).
                "runner.claude-version" | "runner.claude_version" => {
                    cfg.runner.claude_version = Some(value).filter(|v| !v.is_empty())
                }
                other => anyhow::bail!(
                    "unknown key `{other}` (try: core-url | projects-root | update.auto | update.manifest-url | skills.auto_pull | plugins.enabled | plugins.marketplace-repo | plugins.plugin-names | plugins.master-plugins | plugins.checkout | plugins.ref | runner.claude-version)"
                ),
            }
            runner_workspace::plugin_source::resolve(&cfg.plugins)
                .await
                .map_err(|why| anyhow::anyhow!("not saved: {why}"))?;
            cfg.save()?;
            println!("✔ saved {}", Config::path()?.display());
        }
    }
    Ok(())
}
