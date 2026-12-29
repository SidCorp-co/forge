//! On-disk config: `~/.config/forge-runner/config.toml`.
//!
//! Secrets (device token) never live here — they go to the credential store
//! (keychain, or `0600` file fallback). See `auth` (M1).

use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Config {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub core_url: Option<String>,

    /// Non-secret device id returned at pairing time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_id: Option<String>,

    /// The label this box paired under — what the web app's device list calls
    /// it. A refusal that has to name the box to whoever reads it names this,
    /// because the hostname it falls back to is not what a box paired with
    /// `forge-runner login --name X` is listed as, and naming the wrong one
    /// sends a reader looking for a device that is not in the list (ISS-1235).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_name: Option<String>,

    /// Parent dir where repos are placed/cloned when a binding has no explicit path.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub projects_root: Option<PathBuf>,

    #[serde(default)]
    pub runner: RunnerSettings,

    #[serde(default)]
    pub update: UpdateSettings,

    #[serde(default)]
    pub skills: SkillSettings,

    /// Shared-skill delivery via a Claude Code plugin marketplace (ISS-739),
    /// the 3rd channel alongside per-project disk sync (ISS-737) and
    /// MCP-served meta prompts. Defaults to the first-party `forge` plugin,
    /// installed on every device — the driver skill every `drive` job runs
    /// lives there, so a runner without it cannot do the work it was paired
    /// for. An explicit `enabled = false` still opts a device out.
    #[serde(default)]
    pub plugins: PluginSettings,

    /// Which MCP connectors a session on this box may carry (REQ-142): the runner's policy, which a
    /// project's own replaces. Absent, the built-in default applies
    /// (`connector_policy::builtin_default`). Read at every pane placement, so an edit takes
    /// effect on the next pane without a restart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connectors: Option<crate::connector_policy::ConnectorPolicy>,

    /// The Forge Boxes this device runs (ISS-1276): pinned tool versions and resource limits.
    #[serde(default, rename = "box")]
    pub boxes: crate::box_settings::BoxSettings,

    /// project-slug -> local repo binding. One runner is registered per binding.
    #[serde(default)]
    pub bindings: HashMap<String, Binding>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateSettings {
    /// Release manifest URL. Defaults to `{core_url}/api/install/latest.json`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub manifest_url: Option<String>,
    /// When true, the daemon downloads + applies updates and restarts itself.
    /// Defaults to ON (ISS-392) so releases reach the fleet without anyone
    /// editing TOML; the drain guard keeps the restart from interrupting work,
    /// and `forge-runner config set update.auto false` opts a device out.
    /// Absent `[update]`/`auto =` ⇒ ON; an explicit `auto = false` still wins.
    #[serde(default = "default_auto")]
    pub auto: bool,
}

fn default_auto() -> bool {
    true
}

impl Default for UpdateSettings {
    fn default() -> Self {
        Self {
            manifest_url: None,
            auto: default_auto(),
        }
    }
}

/// Device-level shared-skill delivery via a Claude Code plugin marketplace
/// (ISS-739) — the 3rd delivery channel, SHA-pinned.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginSettings {
    /// Master switch. Defaults to ON: the canary widened, and the plugin the
    /// default names carries the driver skill a pipeline job executes.
    /// `forge-runner config set plugins.enabled false` opts a device out.
    #[serde(default = "default_plugins_enabled")]
    pub enabled: bool,
    /// Marketplace source: a GitHub `owner/repo` shorthand or full git URL,
    /// passed straight to `claude plugin marketplace add`. Defaults to the
    /// first-party marketplace.
    #[serde(
        default = "default_marketplace_repo",
        skip_serializing_if = "Option::is_none"
    )]
    pub marketplace_repo: Option<String>,
    /// Plugin name(s) from the marketplace to install + enable. Defaults to
    /// the `forge` plugin; an explicit empty list installs nothing.
    #[serde(default = "default_plugin_names")]
    pub plugin_names: Vec<String>,
    /// Commit SHA the marketplace clone is checked out to right after
    /// `marketplace add`, giving a deterministic floor for the initial
    /// install. When `auto_update` is on, subsequent polls fast-forward past
    /// this pin — it seeds a known-good starting point, it does not lock the
    /// device to that commit forever.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned_ref: Option<String>,
    /// Auto-update the marketplace + installed plugins on each poll.
    /// Defaults ON for the first-party Forge marketplace (owner decision).
    #[serde(default = "default_plugin_auto_update")]
    pub auto_update: bool,
    /// Background sweep cadence, in seconds, after the initial jittered
    /// (<=10min) startup delay.
    #[serde(default = "default_plugin_poll_interval_secs")]
    pub poll_interval_secs: u64,
    /// A plugin marketplace checkout on this box that every pane this runner spawns loads
    /// `plugin_names` from, by `--plugin-dir`, in place of the plugin of the same name registered
    /// in the Claude config dir it shares with other runners. Absent, panes load what is
    /// registered there. `runner_workspace::plugin_source` resolves it and refuses a path that is
    /// not such a checkout.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkout: Option<PathBuf>,
    /// The branch on `checkout`'s `origin` the sweep keeps that checkout fast-forwarded to.
    /// Absent, the sweep leaves the checkout where its owner put it. Needs `checkout`.
    #[serde(rename = "ref", default, skip_serializing_if = "Option::is_none")]
    pub git_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub master_plugins: Vec<String>,
}

fn default_plugin_auto_update() -> bool {
    true
}

/// The first-party marketplace: `github.com/SidCorp-co/forge-plugin`, which
/// carries the `forge` CLI, the session hooks and the `issue-flow` driver
/// skill. `forge-pipeline-skills` was its predecessor and is retired.
pub const DEFAULT_MARKETPLACE_REPO: &str = "SidCorp-co/forge-plugin";
/// The plugin published by [`DEFAULT_MARKETPLACE_REPO`].
pub const DEFAULT_PLUGIN_NAME: &str = "forge";
/// The marketplace the default replaced. A config still naming it is migrated
/// on load, loudly.
pub const RETIRED_MARKETPLACE_REPO: &str = "SidCorp-co/forge-pipeline-skills";

fn default_plugins_enabled() -> bool {
    true
}

fn default_marketplace_repo() -> Option<String> {
    Some(DEFAULT_MARKETPLACE_REPO.to_string())
}

fn default_plugin_names() -> Vec<String> {
    vec![DEFAULT_PLUGIN_NAME.to_string()]
}

fn default_plugin_poll_interval_secs() -> u64 {
    6 * 3600
}

impl PluginSettings {
    /// A config still pointing at the retired marketplace is moved onto the
    /// first-party one and told so. Leaving it would not preserve anything:
    /// the plugin names it carries do not exist in the new marketplace, so
    /// every sweep would fail against a source nobody publishes to.
    fn migrate_retired_marketplace(&mut self, path: &std::path::Path) {
        if self.marketplace_repo.as_deref() != Some(RETIRED_MARKETPLACE_REPO) {
            return;
        }
        self.marketplace_repo = default_marketplace_repo();
        self.plugin_names = default_plugin_names();
        tracing::warn!(
            "{}: `[plugins] marketplace_repo = \"{RETIRED_MARKETPLACE_REPO}\"` is retired — this \
             run uses {DEFAULT_MARKETPLACE_REPO} with plugin `{DEFAULT_PLUGIN_NAME}` instead. \
             Delete the `[plugins]` block, or `forge-runner config set plugins.marketplace-repo \
             {DEFAULT_MARKETPLACE_REPO}`, to stop seeing this.",
            path.display()
        );
    }
}

impl Default for PluginSettings {
    fn default() -> Self {
        Self {
            enabled: default_plugins_enabled(),
            marketplace_repo: default_marketplace_repo(),
            plugin_names: default_plugin_names(),
            pinned_ref: None,
            auto_update: default_plugin_auto_update(),
            poll_interval_secs: default_plugin_poll_interval_secs(),
            checkout: None,
            git_ref: None,
            master_plugins: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillSettings {
    /// Background skill auto-pull. Defaults to ON (ISS-738) after the ISS-736
    /// canary confirmed it fleet-wide; the atomic + hash-gated + instance-locked
    /// sync (ISS-743) makes concurrent pulls torn-read-safe. Absent `[skills]` /
    /// `auto_pull =` ⇒ ON; an explicit `auto_pull = false` opts a device out.
    #[serde(default = "default_skill_auto_pull")]
    pub auto_pull: bool,
}

impl Default for SkillSettings {
    fn default() -> Self {
        Self {
            auto_pull: default_skill_auto_pull(),
        }
    }
}

fn default_skill_auto_pull() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunnerSettings {
    #[serde(default = "default_duplex_max_sessions")]
    pub duplex_max_sessions: u32,
    #[serde(default = "default_max_job_panes")]
    pub max_job_panes: u32,
    /// How many subagents this box runs at once, across every project its masters serve
    /// (ISS-1245): core shares them, one floor per project with work. Sized to the machine, never
    /// to AI quota; unset, [`RunnerSettings::max_subagents`] reads it off the cores the OS reports.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_subagents: Option<u32>,
    /// Hosts a confined chat session may reach beyond the model's endpoint, Forge core and its
    /// MCP servers — `host`, `host:port` or a URL. Each one is a place a prompt-injected chat
    /// can send what it reads, so the default is none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub chat_egress_allow: Vec<String>,
    /// Whether a channel agent's resident session runs as a Claude Code background session in a
    /// sandbox of its own, which its owner attaches to (`forge-runner chat attach <slug>`, ISS-946,
    /// ISS-1268 BR), rather than headless. Off unless a box says so; a box that cannot make the
    /// room runs the session headless and says why.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub chat_panes: bool,
    /// Whether a dispatched run's pane starts confined (ISS-2056): in a sandbox whose home, temp
    /// and runtime trees are empty but for what the run was handed, with an environment built from
    /// a list. Off unless the box's owner turns it on, so an upgrade changes no running pane; a box
    /// that cannot confine refuses the run `BOX_CANNOT_CONFINE_RUN` while this is on, never runs it
    /// bare. Turn it off and restart the daemon to roll back.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub confine_runs: bool,
    /// Directories beyond the run's own that a confined run reads (`~/` allowed), each shown
    /// read-only at its own path where it exists.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub confine_runs_reads: Vec<String>,
    /// Directories beyond the run's own that a confined run writes (a package-manager store, a
    /// build cache), shown writable at their own path where they exist.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub confine_runs_writes: Vec<String>,
    /// The Claude Code version this box runs its background sessions on (ISS-1268 C1): a
    /// different installed version refuses every start with `CLAUDE_VERSION_UNPINNED`, and only a
    /// passing `forge-runner claude canary <version>` moves it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claude_version: Option<String>,
}

impl Default for RunnerSettings {
    fn default() -> Self {
        Self {
            duplex_max_sessions: default_duplex_max_sessions(),
            max_job_panes: default_max_job_panes(),
            max_subagents: None,
            chat_egress_allow: Vec::new(),
            chat_panes: false,
            confine_runs: false,
            confine_runs_reads: Vec::new(),
            confine_runs_writes: Vec::new(),
            claude_version: None,
        }
    }
}

fn default_duplex_max_sessions() -> u32 {
    3
}

fn default_max_job_panes() -> u32 {
    2
}

/// Cores one subagent is given when the box declares no `max_subagents`: a subagent builds, tests
/// and typechecks, so each is a few cores' work, not one.
const CORES_PER_SUBAGENT: usize = 4;
/// The most core takes (`MASTER_SUBAGENTS_MAX` in `@forge/contracts/master-standing`).
pub const MAX_SUBAGENTS: u32 = 64;

/// The subagents a box of `cores` runs at once when its config names none: one per
/// [`CORES_PER_SUBAGENT`] cores, at least 1, at most [`MAX_SUBAGENTS`].
pub fn subagents_for_cores(cores: usize) -> u32 {
    let n = (cores / CORES_PER_SUBAGENT).max(1);
    u32::try_from(n).unwrap_or(MAX_SUBAGENTS).min(MAX_SUBAGENTS)
}

impl RunnerSettings {
    /// The `max_subagents` this box declares to core: its config's, or one sized to its cores. A
    /// box whose OS cannot say how many cores it has is sized at the floor of 1, and says so. A
    /// named value outside the 1..=[`MAX_SUBAGENTS`] core takes is clamped into it, with a warning,
    /// so it never makes every master registration on the box refused.
    pub fn max_subagents(&self) -> u32 {
        if let Some(n) = self.max_subagents {
            let clamped = n.clamp(1, MAX_SUBAGENTS);
            if clamped != n {
                tracing::warn!(
                    "`max_subagents = {n}` under [runner] is outside the 1..={MAX_SUBAGENTS} core takes, so this box declares {clamped}"
                );
            }
            return clamped;
        }
        match std::thread::available_parallelism() {
            Ok(cores) => subagents_for_cores(cores.get()),
            Err(e) => {
                tracing::warn!(
                    "the OS did not say how many cores this box has ({e}), so it declares 1 subagent; set `max_subagents` under [runner] to size it"
                );
                1
            }
        }
    }
}

fn warn_on_retired_concurrency_keys(raw: &str, path: &std::path::Path) {
    const RUNNER_OWNS_IT: &str =
        "pipeline concurrency is decided by this runner — see `duplex_max_sessions`";
    const CHAT_UNCAPPED: &str = "chat no longer has a concurrency limit at all, and the duplex          process ceiling this number used to size now reads `duplex_max_sessions`";
    for (key, tool_written_default, why) in [
        ("max_concurrent", "1", RUNNER_OWNS_IT),
        ("device_max_concurrent", "0", RUNNER_OWNS_IT),
        ("chat_max_concurrent", "3", CHAT_UNCAPPED),
    ] {
        let Some(value) = toml_scalar_in_runner_table(raw, key) else {
            continue;
        };
        if value == tool_written_default {
            continue;
        }
        tracing::warn!(
            "{}: `[runner] {key} = {value}` is no longer read — {why}. Remove the line; it will \
             disappear on the next config write either way.",
            path.display()
        );
    }
}

/// The scalar assigned to `key` inside the `[runner]` table, if the file sets one.
fn toml_scalar_in_runner_table(raw: &str, key: &str) -> Option<String> {
    let mut in_runner = false;
    for line in raw.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            in_runner = line == "[runner]";
            continue;
        }
        if !in_runner {
            continue;
        }
        let Some((name, value)) = line.split_once('=') else {
            continue;
        };
        if name.trim() == key {
            return Some(value.trim().to_string());
        }
    }
    None
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Binding {
    pub repo_path: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// Core project id (uuid). Required to match incoming jobs. Resolved at
    /// pair/bind time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
}

/// The variable naming this runner's config directory, the one holding `config.toml` and
/// `credentials.json`, ahead of the XDG rule. A daemon hands it to every pane it starts, so a
/// pane's `forge-runner` reaches that daemon while `XDG_CONFIG_HOME` stays the user's and every
/// other tool there reads its own config (ISS-574). It names a location, never a credential.
pub const CONFIG_DIR_ENV: &str = "FORGE_RUNNER_CONFIG_DIR";

/// `~/.config/forge-runner`, or the directory [`CONFIG_DIR_ENV`] names, where every file this
/// box writes about itself sits. [`Config::path`] names the same directory for reading.
pub fn base_dir() -> Result<PathBuf> {
    base_dir_from(std::env::var_os(CONFIG_DIR_ENV), os_config_dir)
}

/// The config directory a [`CONFIG_DIR_ENV`] value names: `None` where it is unset or empty
/// (an empty variable reads as unset, as the XDG ones do), refused by name where it is relative,
/// since a relative one would name a different directory from every working directory.
pub fn named_dir(value: Option<std::ffi::OsString>) -> Result<Option<PathBuf>> {
    let Some(value) = value.filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    let dir = PathBuf::from(value);
    if dir.is_absolute() {
        return Ok(Some(dir));
    }
    Err(Error::Config(format!(
        "{CONFIG_DIR_ENV}={} is a relative path: it must name the runner's config directory \
         (the one holding config.toml) by an absolute path, or be unset",
        dir.display()
    )))
}

fn base_dir_from(
    named: Option<std::ffi::OsString>,
    os_dir: impl FnOnce() -> Result<PathBuf>,
) -> Result<PathBuf> {
    match named_dir(named)? {
        Some(dir) => Ok(dir),
        None => Ok(os_dir()?.join("forge-runner")),
    }
}

fn os_config_dir() -> Result<PathBuf> {
    dirs_next::config_dir().ok_or_else(|| Error::Config("cannot resolve OS config dir".into()))
}

impl Config {
    /// `config.toml` in [`base_dir`].
    pub fn path() -> Result<PathBuf> {
        Ok(base_dir()?.join("config.toml"))
    }

    /// Load config, or a default if the file does not exist yet.
    pub fn load() -> Result<Self> {
        Self::load_in(&base_dir()?)
    }

    /// [`Config::load`] from the config directory `dir`, for a reader handed the daemon's
    /// directory rather than resolving it from this process's environment.
    pub fn load_in(dir: &std::path::Path) -> Result<Self> {
        let p = dir.join("config.toml");
        if !p.exists() {
            return Ok(Self::default());
        }
        let raw = std::fs::read_to_string(&p)?;
        warn_on_retired_concurrency_keys(&raw, &p);
        let mut cfg: Config = toml::from_str(&raw)
            .map_err(|e| Error::Config(format!("parse {}: {e}", p.display())))?;
        cfg.plugins.migrate_retired_marketplace(&p);
        Ok(cfg)
    }

    /// This config with the box-size fields of `[runner]` (`max_job_panes`, `max_subagents`) read
    /// again from `raw`, config.toml as it stands now, so a box raised or lowered while its daemon
    /// runs declares the new size to core within one sweep, no restart (ISS-2060). Every other
    /// field stays what the daemon started with. A field that is not a whole number `u32` holds, or
    /// a file that does not parse, keeps the value the daemon holds and is named in the second
    /// return, never zeroed; a field removed from the file is the default.
    pub fn resized_from(&self, raw: &str) -> (Config, Vec<String>) {
        let mut next = self.clone();
        let table: toml::Table = match raw.parse() {
            Ok(t) => t,
            Err(e) => {
                return (
                    next,
                    vec![format!(
                        "config.toml does not parse ({e}), so every size field keeps the value the daemon holds (max_job_panes = {}, max_subagents = {})",
                        self.runner.max_job_panes,
                        self.runner.max_subagents()
                    )],
                )
            }
        };
        let runner = table.get("runner").and_then(|v| v.as_table());
        let mut problems = Vec::new();
        let mut read = |key: &str| -> Option<Option<u32>> {
            match runner.and_then(|r| r.get(key)) {
                None => Some(None),
                Some(v) => match v.as_integer().and_then(|n| u32::try_from(n).ok()) {
                    Some(n) => Some(Some(n)),
                    None => {
                        problems.push(format!(
                            "`{key} = {v}` under [runner] is not a whole number from 0 to {}, so the daemon keeps the value it holds",
                            u32::MAX
                        ));
                        None
                    }
                },
            }
        };
        if let Some(n) = read("max_job_panes") {
            next.runner.max_job_panes = n.unwrap_or_else(default_max_job_panes);
        }
        if let Some(n) = read("max_subagents") {
            next.runner.max_subagents = n;
        }
        (next, problems)
    }

    /// [`Config::resized_from`] over the file [`Config::path`] names, with what it could not read
    /// logged. A file that cannot be read keeps the sizes the daemon holds.
    pub fn resized(&self) -> Config {
        let raw = Self::path().and_then(|p| {
            std::fs::read_to_string(&p)
                .map_err(|e| Error::Config(format!("read {}: {e}", p.display())))
        });
        let raw = match raw {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!(
                    "[config] size fields not re-read ({e}); the daemon keeps the sizes it holds"
                );
                return self.clone();
            }
        };
        let (next, problems) = self.resized_from(&raw);
        for p in problems {
            tracing::warn!("[config] {p}");
        }
        if next.runner.max_job_panes != self.runner.max_job_panes
            || next.runner.max_subagents() != self.runner.max_subagents()
        {
            tracing::info!(
                "[config] box size now max_job_panes = {}, max_subagents = {} (was {}, {})",
                next.runner.max_job_panes,
                next.runner.max_subagents(),
                self.runner.max_job_panes,
                self.runner.max_subagents()
            );
        }
        next
    }

    /// Write what this build changed into the file, keeping every key, section and comment it
    /// does not know ([`crate::config_edit`], ISS-1304). Atomic (`.tmp` + rename).
    pub fn save(&self) -> Result<()> {
        self.save_in(&base_dir()?)
    }

    /// [`Config::save`] into the config directory `dir`.
    pub fn save_in(&self, dir: &std::path::Path) -> Result<()> {
        crate::config_edit::write_lossless(&dir.join("config.toml"), self)
    }

    /// Every binding key carrying `project_id`, sorted. A checkout is keyed by its project's id:
    /// the key is the slug it was bound under, which a rename leaves behind (ISS-2369).
    pub fn binding_keys_of(&self, project_id: &str) -> Vec<String> {
        let mut keys: Vec<String> = self
            .bindings
            .iter()
            .filter(|(_, b)| b.project_id.as_deref() == Some(project_id))
            .map(|(k, _)| k.clone())
            .collect();
        keys.sort();
        keys
    }

    /// Bind `slug` to `binding`, removing every other key that carries the same project id, so a
    /// project is bound once on this box whatever slug it was bound under before. Answers the keys
    /// it removed.
    pub fn bind_checkout(&mut self, slug: &str, binding: Binding) -> Vec<String> {
        let stale: Vec<String> = binding
            .project_id
            .as_deref()
            .map(|id| self.binding_keys_of(id))
            .unwrap_or_default()
            .into_iter()
            .filter(|k| k != slug)
            .collect();
        for key in &stale {
            self.bindings.remove(key);
        }
        self.bindings.insert(slug.to_string(), binding);
        stale
    }
}

pub fn unoverridden_config_dir() -> Option<std::path::PathBuf> {
    #[cfg(target_os = "linux")]
    {
        dirs_next::home_dir().map(|h| h.join(".config").join("forge-runner"))
    }
    // Only Linux has the user manager this unit is placed in, and `dirs_next`
    // consults no XDG variable elsewhere, so the resolved dir IS the box's own.
    #[cfg(not(target_os = "linux"))]
    {
        dirs_next::config_dir().map(|d| d.join("forge-runner"))
    }
}

/// Whether `dir` is the config dir this box's user resolves with no override: the daemon that
/// owns the box-wide names (the session unit, the OS data dir's ledger) rather than a second one.
pub fn is_the_boxs_own_config_dir(dir: &std::path::Path) -> bool {
    unoverridden_config_dir().is_none_or(|own| resolved(dir) == resolved(&own))
}

pub fn resolved(p: &std::path::Path) -> std::path::PathBuf {
    if let Ok(whole) = p.canonicalize() {
        return whole;
    }
    let mut missing: Vec<std::ffi::OsString> = Vec::new();
    let mut cursor = p;
    while let (Some(parent), Some(name)) = (cursor.parent(), cursor.file_name()) {
        missing.push(name.to_os_string());
        if let Ok(base) = parent.canonicalize() {
            let mut out = base;
            for part in missing.iter().rev() {
                out.push(part);
            }
            return out;
        }
        cursor = parent;
    }
    p.to_path_buf()
}

/// The directory this box's marks and its plugin clones sit in.
pub fn config_dir() -> Option<PathBuf> {
    base_dir().ok()
}

/// The directory this box keeps `slug`'s master transcript and last exit in.
/// The daemon writes the record here, so it resolves through
/// [`crate::config::base_dir`].
pub fn master_dir(slug: &str) -> crate::error::Result<PathBuf> {
    Ok(master_dir_in(&base_dir()?, slug))
}

/// [`master_dir`] under the config directory `base`, for a reader handed the daemon's directory
/// rather than resolving it from this process's environment.
pub fn master_dir_in(base: &std::path::Path, slug: &str) -> PathBuf {
    base.join("master").join(slug)
}

#[cfg(test)]
mod tests {
    use super::{base_dir_from, named_dir, Config, CONFIG_DIR_ENV};
    use std::ffi::OsString;
    use std::path::PathBuf;

    fn xdg_rule() -> crate::error::Result<PathBuf> {
        Ok(PathBuf::from("/home/u/.forge-dev-runner/xdg"))
    }

    #[test]
    fn the_runner_variable_names_the_config_dir_over_the_xdg_rule() {
        // absolute on every platform: "/srv/..." is relative on Windows, and refused there
        let dir = std::env::temp_dir().join("srv/daemon/forge-runner");
        assert_eq!(
            base_dir_from(Some(dir.clone().into_os_string()), xdg_rule).unwrap(),
            dir,
            "{CONFIG_DIR_ENV} set: forge-runner resolved its config from XDG_CONFIG_HOME instead"
        );
    }

    #[test]
    fn an_unset_or_empty_runner_variable_leaves_the_xdg_rule() {
        let want = PathBuf::from("/home/u/.forge-dev-runner/xdg/forge-runner");
        assert_eq!(base_dir_from(None, xdg_rule).unwrap(), want);
        assert_eq!(
            base_dir_from(Some(OsString::new()), xdg_rule).unwrap(),
            want
        );
    }

    #[test]
    fn a_relative_runner_variable_is_refused_by_name() {
        let err = base_dir_from(Some(OsString::from("cfg/forge-runner")), xdg_rule)
            .expect_err("a relative config dir was taken")
            .to_string();
        assert!(err.contains(CONFIG_DIR_ENV), "{err}");
        assert!(err.contains("cfg/forge-runner"), "{err}");
        assert!(named_dir(Some(OsString::from("cfg"))).is_err());
    }

    #[test]
    fn a_box_declares_the_subagents_its_config_names_or_one_per_four_cores() {
        let named: Config = toml::from_str("[runner]\nmax_subagents = 6\n").unwrap();
        assert_eq!(named.runner.max_subagents(), 6);
        let unset: Config = toml::from_str("[runner]\n").unwrap();
        assert_eq!(unset.runner.max_subagents, None);
        assert!(!toml::to_string(&unset).unwrap().contains("max_subagents"));
        assert!(unset.runner.max_subagents() >= 1);
        use super::{subagents_for_cores, MAX_SUBAGENTS};
        // core takes 1..=MAX_SUBAGENTS: a named value outside it is clamped, not sent to be refused
        for (named, declared) in [(0, 1), (100, MAX_SUBAGENTS), (8, 8)] {
            let cfg: Config =
                toml::from_str(&format!("[runner]\nmax_subagents = {named}\n")).unwrap();
            assert_eq!(
                cfg.runner.max_subagents(),
                declared,
                "max_subagents = {named}"
            );
        }
        assert_eq!(subagents_for_cores(1), 1);
        assert_eq!(subagents_for_cores(7), 1);
        assert_eq!(subagents_for_cores(8), 2);
        assert_eq!(subagents_for_cores(32), 8);
        assert_eq!(subagents_for_cores(4096), MAX_SUBAGENTS);
    }

    #[test]
    fn a_plugins_block_with_no_checkout_reads_none_and_writes_none_back() {
        let cfg: Config = toml::from_str("[plugins]\nenabled = true\n").unwrap();
        assert_eq!(cfg.plugins.checkout, None);
        assert_eq!(cfg.plugins.git_ref, None);
        let saved = toml::to_string_pretty(&cfg).unwrap();
        assert!(
            !saved.contains("checkout") && !saved.contains("ref ="),
            "{saved}"
        );
    }

    #[test]
    fn a_plugins_checkout_and_ref_read_from_the_keys_an_operator_writes() {
        let raw = "[plugins]\ncheckout = \"/srv/forge-plugin-dev\"\nref = \"dev\"\n";
        let cfg: Config = toml::from_str(raw).unwrap();
        assert_eq!(
            cfg.plugins.checkout.as_deref(),
            Some(std::path::Path::new("/srv/forge-plugin-dev"))
        );
        assert_eq!(cfg.plugins.git_ref.as_deref(), Some("dev"));
        let saved = toml::to_string_pretty(&cfg).unwrap();
        assert!(saved.contains("ref = \"dev\""), "{saved}");
    }

    #[test]
    fn a_config_written_with_the_retired_claude_mode_still_loads_and_does_not_write_it_back() {
        let cfg: Config = toml::from_str("core_url = \"https://x\"\nclaude_mode = \"wsl\"\n")
            .expect("a key nothing reads must not refuse the whole config");
        assert_eq!(cfg.core_url.as_deref(), Some("https://x"));
        let saved = toml::to_string_pretty(&cfg).unwrap();
        assert!(!saved.contains("claude_mode"), "{saved}");
    }

    #[test]
    fn the_box_size_is_read_again_from_the_file_as_it_stands() {
        let start: Config =
            toml::from_str("[runner]\nmax_job_panes = 4\nmax_subagents = 20\nchat_panes = true\n")
                .unwrap();
        let (next, problems) =
            start.resized_from("[runner]\nmax_job_panes = 5\nmax_subagents = 30\n");
        assert!(problems.is_empty(), "{problems:?}");
        assert_eq!(
            (next.runner.max_job_panes, next.runner.max_subagents()),
            (5, 30)
        );
        assert!(next.runner.chat_panes, "other fields stay the start's");
        let (gone, _) = next.resized_from("");
        assert_eq!(gone.runner.max_job_panes, 2);
        assert_eq!(gone.runner.max_subagents, None);
    }

    #[test]
    fn an_unparseable_size_field_keeps_the_old_value_and_is_named() {
        let start: Config =
            toml::from_str("[runner]\nmax_job_panes = 4\nmax_subagents = 20\n").unwrap();
        for bad in ["\"many\"", "-3", "4294967296", "2.5"] {
            let (next, problems) = start.resized_from(&format!(
                "[runner]\nmax_job_panes = 7\nmax_subagents = {bad}\n"
            ));
            assert_eq!(next.runner.max_subagents(), 20, "{bad}");
            assert_eq!(
                next.runner.max_job_panes, 7,
                "the field that parsed still moves"
            );
            assert!(
                problems.len() == 1 && problems[0].contains("max_subagents"),
                "{problems:?}"
            );
        }
        let (next, problems) = start.resized_from("[runner\nmax_subagents = 9");
        assert_eq!(
            (next.runner.max_job_panes, next.runner.max_subagents()),
            (4, 20)
        );
        assert!(problems[0].contains("does not parse"), "{problems:?}");
    }
}
