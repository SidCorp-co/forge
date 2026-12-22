//! Writing a checkout's connector policy where Claude Code reads it (REQ-142).
//!
//! Claude Code reads `projects["<working directory>"].disabledMcpServers` from its own config JSON
//! when a session starts there (measured on 2.1.322: the list names connectors as `claude.ai <Name>`
//! and `plugin:<plugin>:<server>`), and loads none of what it names. This module computes which
//! connectors the effective policy switches off, refuses a policy that names none this box knows,
//! writes the list for the checkout when a pane is placed, and records what it did where
//! `forge-runner connectors show` reads it.
//!
//! The list is the policy's: placement sets `disabledMcpServers` to exactly what the policy
//! switches off, so a connector a person toggled by hand in `/mcp` for that checkout is put back at
//! the next placement.

use std::path::{Path, PathBuf};

use runner_platform::connector_policy::{self, ConnectorPolicy, Effective, Source, RESERVED};
use serde_json::{json, Value};

const FIELD: &str = "disabledMcpServers";

/// Where this box's Claude Code keeps its config JSON and its cache directory.
#[derive(Debug, Clone)]
pub struct ClaudeHome {
    pub json: PathBuf,
    pub dir: PathBuf,
}

impl ClaudeHome {
    pub fn from_env() -> Option<Self> {
        if let Ok(dir) = std::env::var("CLAUDE_CONFIG_DIR") {
            if !dir.is_empty() {
                let dir = PathBuf::from(dir);
                return Some(Self {
                    json: dir.join(".claude.json"),
                    dir,
                });
            }
        }
        let home = dirs_next::home_dir()?;
        Some(Self {
            json: home.join(".claude.json"),
            dir: home.join(".claude"),
        })
    }

    pub fn under(dir: &Path) -> Self {
        Self {
            json: dir.join(".claude.json"),
            dir: dir.to_path_buf(),
        }
    }
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn strings_of(v: Option<&Value>) -> impl Iterator<Item = String> + '_ {
    v.and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|s| s.as_str().map(str::to_string))
}

/// The connectors this box knows: the claude.ai ones the account has exposed here (Claude Code
/// records each it has connected or asked for authorisation), the user-level servers, and the
/// servers of every installed plugin and of every plugin the account synced into
/// `plugins/synced`, and the claude.ai connectors the owner's lists name (the account's own list is
/// served over the network, so one never connected here is not on disk). Sorted.
pub fn known(home: &ClaudeHome) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Some(cfg) = read_json(&home.json) {
        out.extend(strings_of(cfg.get("claudeAiMcpEverConnected")));
        out.extend(strings_of(cfg.get("mcpNeedsAuthNoticed")));
        if let Some(servers) = cfg.get("mcpServers").and_then(Value::as_object) {
            out.extend(servers.keys().cloned());
        }
    }
    if let Some(cache) = read_json(&home.dir.join("mcp-needs-auth-cache.json")) {
        if let Some(map) = cache.as_object() {
            out.extend(map.keys().cloned());
        }
    }
    out.extend(plugin_servers(&home.dir));
    out.extend(synced_plugin_servers(&home.dir));
    out.extend(connector_policy::owner_named());
    out.retain(|n| !RESERVED.contains(&n.as_str()) && !n.trim().is_empty());
    out.sort();
    out.dedup();
    out
}

/// Servers declared by `<dir>/.mcp.json` and the `mcpServers` of `<dir>/.claude-plugin/plugin.json`.
fn declared_servers(root: &Path) -> Vec<String> {
    let mut declared: Vec<String> = Vec::new();
    if let Some(mcp) = read_json(&root.join(".mcp.json")) {
        let servers = mcp.get("mcpServers").unwrap_or(&mcp);
        if let Some(map) = servers.as_object() {
            declared.extend(
                map.iter()
                    .filter(|(_, v)| v.is_object())
                    .map(|(k, _)| k.clone()),
            );
        }
    }
    if let Some(manifest) = read_json(&root.join(".claude-plugin").join("plugin.json")) {
        if let Some(map) = manifest.get("mcpServers").and_then(Value::as_object) {
            declared.extend(map.keys().cloned());
        }
    }
    declared
}

/// Plugins the claude.ai account syncs to this box live at
/// `plugins/synced/<org>_<bucket>/<plugin>[~gN]/`, outside `installed_plugins.json`, and Claude
/// Code loads their servers as `plugin:<manifest name>:<server>`.
fn synced_plugin_servers(claude_dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let Ok(buckets) = std::fs::read_dir(claude_dir.join("plugins").join("synced")) else {
        return out;
    };
    for bucket in buckets.flatten() {
        if bucket.file_name().to_string_lossy().starts_with('.') || !bucket.path().is_dir() {
            continue;
        }
        let Ok(plugins) = std::fs::read_dir(bucket.path()) else {
            continue;
        };
        for root in plugins.flatten().map(|e| e.path()) {
            let Some(name) = read_json(&root.join(".claude-plugin").join("plugin.json"))
                .and_then(|m| m.get("name").and_then(Value::as_str).map(str::to_string))
            else {
                continue;
            };
            out.extend(
                declared_servers(&root)
                    .into_iter()
                    .map(|s| format!("plugin:{name}:{s}")),
            );
        }
    }
    out
}

fn plugin_servers(claude_dir: &Path) -> Vec<String> {
    let Some(installed) = read_json(&claude_dir.join("plugins").join("installed_plugins.json"))
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let Some(plugins) = installed.get("plugins").and_then(Value::as_object) else {
        return out;
    };
    for (key, installs) in plugins {
        let plugin = key.split('@').next().unwrap_or(key);
        for install in installs.as_array().into_iter().flatten() {
            let Some(root) = install.get("installPath").and_then(Value::as_str) else {
                continue;
            };
            let root = Path::new(root);
            let declared = declared_servers(root);
            out.extend(declared.into_iter().map(|s| format!("plugin:{plugin}:{s}")));
        }
    }
    out
}

/// Set `disabledMcpServers` for `dir` (and its resolved path, which Claude Code may key by) to
/// `disabled`. `Ok(true)` when the file changed. Nothing is written for a directory that has no
/// entry and nothing to switch off.
pub fn write_disabled(json: &Path, dir: &Path, disabled: &[String]) -> Result<bool, String> {
    let mut root = match std::fs::read(json) {
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes)
            .map_err(|e| format!("{} is not valid JSON: {e}", json.display()))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(e) => return Err(format!("read {}: {e}", json.display())),
    };
    let Some(top) = root.as_object_mut() else {
        return Err(format!("{} is not a JSON object", json.display()));
    };
    let want = Value::Array(disabled.iter().map(|s| Value::String(s.clone())).collect());
    let mut wrote = false;
    for key in crate::trust::keys_for(dir) {
        let projects = top.entry("projects").or_insert_with(|| json!({}));
        let Some(map) = projects.as_object_mut() else {
            return Err(format!("{}: `projects` is not an object", json.display()));
        };
        if disabled.is_empty() && !map.contains_key(&key) {
            continue;
        }
        let entry = map.entry(key).or_insert_with(|| json!({}));
        let Some(obj) = entry.as_object_mut() else {
            return Err(format!(
                "{}: a project entry is not an object",
                json.display()
            ));
        };
        let held = obj.get(FIELD).cloned().unwrap_or_else(|| json!([]));
        if held == want {
            continue;
        }
        obj.insert(FIELD.into(), want.clone());
        wrote = true;
    }
    if wrote {
        crate::trust::write_atomic(json, &root)?;
    }
    Ok(wrote)
}

/// What one placement decided and did.
#[derive(Debug, Clone)]
pub struct Placement {
    pub source: Source,
    pub policy: Option<ConnectorPolicy>,
    pub known: usize,
    pub disabled: Vec<String>,
    /// `Ok(true)` when the config JSON changed, `Err` the refusal and nothing written.
    pub outcome: Result<bool, String>,
}

impl Placement {
    pub fn says(&self, slug: &str) -> String {
        match &self.outcome {
            Ok(_) => format!(
                "[connectors] {slug}: {} connector(s) of {} known are off for this session, by {}{}",
                self.disabled.len(),
                self.known,
                self.source.says(),
                if self.disabled.is_empty() {
                    String::new()
                } else {
                    format!(": {}", self.disabled.join(", "))
                }
            ),
            Err(why) => format!(
                "[connectors] {slug}: the policy from {} was REFUSED and nothing was written, so \
                 this session carries whatever the checkout already had: {why}",
                self.source.says()
            ),
        }
    }
}

/// The effective policy, refused where it is malformed or names a connector this box does not know.
/// A project policy that does not parse is refused, never replaced by the runner's.
pub fn resolve(
    home: &ClaudeHome,
    project: Option<&Value>,
    runner: Option<&ConnectorPolicy>,
) -> (Source, Result<(ConnectorPolicy, Vec<String>), String>) {
    let (source, policy) = match project.filter(|v| !v.is_null()) {
        Some(v) => (
            Source::Project,
            ConnectorPolicy::from_value(v).map_err(|e| format!("project policy: {e}")),
        ),
        None => {
            let Effective { source, policy } = connector_policy::effective(None, runner.cloned());
            let checked = policy
                .check_shape()
                .map_err(|e| format!("runner policy: {e}"))
                .map(|()| policy);
            (source, checked)
        }
    };
    let known = known(home);
    let result = policy.and_then(|p| {
        if source != Source::BuiltIn {
            p.check_known(&known).map_err(|e| {
                format!(
                    "{} policy: {} ({})",
                    if source == Source::Project {
                        "project"
                    } else {
                        "runner"
                    },
                    e,
                    if source == Source::Project {
                        "fix execution.connectors in the project config"
                    } else {
                        "fix [connectors] with `forge-runner connectors set`"
                    }
                )
            })?;
        }
        let off = p.disabled_among(&known);
        Ok((p, off))
    });
    (source, result)
}

/// Decide and write the connector list for the checkouts `dirs`, then record it.
pub fn place_in(
    home: &ClaudeHome,
    record_dir: Option<&Path>,
    slug: &str,
    dirs: &[&Path],
    project: Option<&Value>,
    runner: Option<&ConnectorPolicy>,
) -> Placement {
    let known_count = known(home).len();
    let (source, resolved) = resolve(home, project, runner);
    let placement = match resolved {
        Err(why) => Placement {
            source,
            policy: None,
            known: known_count,
            disabled: Vec::new(),
            outcome: Err(why),
        },
        Ok((policy, disabled)) => {
            let mut wrote = false;
            let mut failure = None;
            for dir in dirs {
                match write_disabled(&home.json, dir, &disabled) {
                    Ok(w) => wrote |= w,
                    Err(e) => {
                        failure = Some(e);
                        break;
                    }
                }
            }
            Placement {
                source,
                policy: Some(policy),
                known: known_count,
                disabled,
                outcome: failure.map_or(Ok(wrote), Err),
            }
        }
    };
    if let Some(dir) = record_dir {
        record(dir, slug, dirs, &placement);
    }
    placement
}

/// What a placement leaves for `forge-runner connectors show`.
fn record(dir: &Path, slug: &str, dirs: &[&Path], p: &Placement) {
    let body = json!({
        "at": runner_platform::clock::now_secs(),
        "source": p.source,
        "known": p.known,
        "disabled": p.disabled,
        "dirs": dirs.iter().map(|d| d.display().to_string()).collect::<Vec<_>>(),
        "refused": p.outcome.as_ref().err(),
    });
    let dir = dir.join("connectors");
    let write = || -> std::io::Result<()> {
        std::fs::create_dir_all(&dir)?;
        let tmp = dir.join(format!("{slug}.json.tmp"));
        std::fs::write(&tmp, serde_json::to_vec_pretty(&body).unwrap_or_default())?;
        std::fs::rename(&tmp, dir.join(format!("{slug}.json")))
    };
    if let Err(e) = write() {
        tracing::warn!("[connectors] {slug}: the placement record was not written: {e}");
    }
}

/// The record `place` left for `slug`, as JSON, or `None` before the first placement.
pub fn recorded(record_dir: &Path, slug: &str) -> Option<Value> {
    read_json(&record_dir.join("connectors").join(format!("{slug}.json")))
}

/// Place a pane or run in `dirs` under the policy now in force on this box: the project's (as
/// core served it), else `[connectors]` in this box's config, else the built-in default. The
/// config is read here, so an edit reaches the next placement with no restart. Logs one line and
/// answers it for a caller that shows it on the pane.
pub fn place(slug: &str, dirs: &[&Path], project: Option<&Value>) -> String {
    let Some(home) = ClaudeHome::from_env() else {
        let says = format!("[connectors] {slug}: cannot resolve the Claude config directory; no connector policy was written");
        tracing::error!("{says}");
        return says;
    };
    let cfg = match runner_platform::config::Config::load() {
        Ok(c) => c,
        Err(e) => {
            let says = format!(
                "[connectors] {slug}: config.toml was not read ({e}); no connector policy was written"
            );
            tracing::error!("{says}");
            return says;
        }
    };
    let record_dir = runner_platform::config::config_dir();
    let placement = place_in(
        &home,
        record_dir.as_deref(),
        slug,
        dirs,
        project,
        cfg.connectors.as_ref(),
    );
    let says = placement.says(slug);
    if placement.outcome.is_err() {
        tracing::error!("{says}");
    } else {
        tracing::info!("{says}");
    }
    says
}

#[cfg(test)]
#[path = "connectors_tests.rs"]
mod tests;
