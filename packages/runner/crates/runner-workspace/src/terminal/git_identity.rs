//! A git identity for a pane whose checkout resolves none (ISS-2409).
//!
//! A box with no `user.email` anywhere fails every commit and every rebase pick a pane makes
//! (`unable to auto-detect email address`), so a cut tree is unusable until somebody sets one by
//! hand. The variables below stand in only for a field the checkout's config leaves unset: git
//! reads `GIT_*_NAME`/`GIT_*_EMAIL` ahead of every config scope, so one set beside a configured
//! field would override the repository's own identity.

use std::path::Path;
use std::process::{Command, Stdio};

/// The name a pane commits under where its checkout configures none.
pub const AGENT_NAME: &str = "Forge agent";

/// The author and committer variables a pane working in `checkout` is started with: for each of
/// `user.name` and `user.email` that no config scope of the checkout sets, the pair that stands in
/// for it; nothing for a field the config sets.
pub fn git_identity_env(checkout: &Path) -> Vec<(String, String)> {
    identity_for(checkout, &[])
}

pub(crate) fn identity_for(checkout: &Path, git_env: &[(&str, &str)]) -> Vec<(String, String)> {
    let mut env = Vec::new();
    if !configured(checkout, "user.name", git_env) {
        for var in ["GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME"] {
            env.push((var.to_string(), AGENT_NAME.to_string()));
        }
    }
    if !configured(checkout, "user.email", git_env) {
        let host = hostname::get()
            .ok()
            .map(|h| h.to_string_lossy().into_owned())
            .filter(|h| !h.is_empty())
            .unwrap_or_else(|| "box".into());
        let email = format!("forge-agent@{host}.invalid");
        for var in ["GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL"] {
            env.push((var.to_string(), email.clone()));
        }
    }
    env
}

fn configured(checkout: &Path, key: &str, git_env: &[(&str, &str)]) -> bool {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(checkout)
        .args(["config", "--get", key])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    for (k, v) in git_env {
        cmd.env(k, v);
    }
    cmd.output()
        .is_ok_and(|out| out.status.success() && !out.stdout.trim_ascii().is_empty())
}

#[cfg(test)]
#[path = "git_identity_tests.rs"]
mod tests;
