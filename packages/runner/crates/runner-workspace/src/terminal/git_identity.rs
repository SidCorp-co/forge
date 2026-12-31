//! The committer identity a pane's git falls back to on a box that configures none (ISS-2409).
//!
//! It is handed as the SYSTEM config file, the lowest scope git reads: a person's global config,
//! every repository's own config and any identity set after the pane started all outrank it.
//! `GIT_AUTHOR_*`/`GIT_COMMITTER_*` or `GIT_CONFIG_COUNT` would outrank a repository's own.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub const AGENT_NAME: &str = "Forge agent";

const SYSTEM_VAR: &str = "GIT_CONFIG_SYSTEM";
const FILE: &str = "git/fallback-identity.gitconfig";

/// What a pane is started with, writing the fallback file under this daemon's config dir first;
/// empty, and said, where it cannot be written.
pub fn git_identity_env() -> Vec<(String, String)> {
    let Some(dir) = runner_platform::config::config_dir() else {
        return Vec::new();
    };
    match fallback_in(&dir, real_system_config().as_deref()) {
        Ok(path) => handed(&path),
        Err(e) => {
            tracing::warn!(
                "[terminal] a pane starts with no fallback git identity: {} could not be written ({e}), so on a box with none configured its commits and rebases fail",
                dir.join(FILE).display()
            );
            Vec::new()
        }
    }
}

/// [`git_identity_env`] as a pane started now would carry it, writing and saying nothing: the file
/// is named only where it already holds what a start would write.
pub fn git_identity_env_read() -> Vec<(String, String)> {
    let Some(dir) = runner_platform::config::config_dir() else {
        return Vec::new();
    };
    let path = dir.join(FILE);
    let body = body(real_system_config().as_deref());
    match std::fs::read_to_string(&path) {
        Ok(held) if held == body => handed(&path),
        _ => Vec::new(),
    }
}

fn handed(path: &Path) -> Vec<(String, String)> {
    vec![(SYSTEM_VAR.into(), path.to_string_lossy().into_owned())]
}

/// Write the fallback file under `dir`, including `system` (the config git would otherwise read as
/// its system scope) after the identity, so a system-wide identity still wins over it.
pub(crate) fn fallback_in(dir: &Path, system: Option<&Path>) -> std::io::Result<PathBuf> {
    let path = dir.join(FILE);
    let body = body(system);
    if std::fs::read_to_string(&path).is_ok_and(|held| held == body) {
        return Ok(path);
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    std::fs::write(&tmp, &body)?;
    std::fs::rename(&tmp, &path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    Ok(path)
}

fn body(system: Option<&Path>) -> String {
    let host = hostname::get()
        .ok()
        .map(|h| h.to_string_lossy().into_owned())
        .filter(|h| !h.is_empty())
        .unwrap_or_else(|| "box".into());
    let mut out = format!(
        "# forge-runner: the identity a pane's git falls back to; every other scope outranks it (ISS-2409)\n[user]\n\tname = {}\n\temail = {}\n",
        quoted(AGENT_NAME),
        quoted(&format!("forge-agent@{host}.invalid"))
    );
    if let Some(system) = system {
        out.push_str(&format!(
            "[include]\n\tpath = {}\n",
            quoted(&system.to_string_lossy())
        ));
    }
    out
}

fn quoted(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

/// The system config git reads in this daemon's environment, unless it is already this file.
fn real_system_config() -> Option<PathBuf> {
    let out = Command::new("git")
        .args(["var", SYSTEM_VAR])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success());
    let path = match out {
        Some(o) => PathBuf::from(String::from_utf8_lossy(&o.stdout).trim()),
        None => PathBuf::from("/etc/gitconfig"),
    };
    (!path.as_os_str().is_empty() && !path.ends_with(FILE)).then_some(path)
}

#[cfg(test)]
#[path = "git_identity_tests.rs"]
mod tests;
