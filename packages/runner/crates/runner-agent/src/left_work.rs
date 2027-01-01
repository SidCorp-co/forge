//! What a fire's session left in its worktrees, told to core once its process ends (ISS-2284 c129).

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use runner_platform::git::{git, git_line};
use runner_transport::{agent_sessions, CoreClient};
use serde::Serialize;
use tokio::sync::{mpsc, oneshot};

use crate::RunnerEvent;

/// Core ends the stream of a session it failed while its process may still be committing.
pub(crate) const PROCESS_END_WAIT: Duration = Duration::from_secs(3 * 60 * 60);

const MAX_TREES: usize = 20;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LeftTree {
    pub worktree: String,
    pub branch: Option<String>,
    pub commit: String,
    pub commits_unpushed: Option<u32>,
    pub dirty: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct LeftWork {
    pub trees: Vec<LeftTree>,
    pub unread: Option<String>,
}

struct Listed {
    path: String,
    head: Option<String>,
    branch: Option<String>,
}

fn listed(porcelain: &str) -> Vec<Listed> {
    let mut out: Vec<Listed> = Vec::new();
    for line in porcelain.lines() {
        if let Some(path) = line.strip_prefix("worktree ") {
            out.push(Listed {
                path: path.to_string(),
                head: None,
                branch: None,
            });
        } else if let Some(last) = out.last_mut() {
            if let Some(head) = line.strip_prefix("HEAD ") {
                last.head = Some(head.to_string());
            } else if let Some(branch) = line.strip_prefix("branch ") {
                last.branch = Some(branch.trim_start_matches("refs/heads/").to_string());
            }
        }
    }
    out
}

fn secs(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

async fn made_at(dir: &Path) -> Option<u64> {
    let admin = git_line(dir, &["rev-parse", "--absolute-git-dir"]).await?;
    if !admin.contains("/worktrees/") {
        return None;
    }
    let meta = std::fs::metadata(&admin).ok()?;
    meta.created().or_else(|_| meta.modified()).ok().map(secs)
}

async fn count(dir: &Path, args: &[&str]) -> Option<u32> {
    git_line(dir, args).await?.parse().ok()
}

pub(crate) async fn read(checkout: &Path, since: SystemTime) -> LeftWork {
    let since = secs(since);
    let listing = match git(checkout, &["worktree", "list", "--porcelain"]).await {
        Some(out) if out.status.success() => String::from_utf8_lossy(&out.stdout).to_string(),
        _ => {
            return LeftWork {
                trees: Vec::new(),
                unread: Some(format!(
                    "`git worktree list` could not be read at {}",
                    checkout.display()
                )),
            }
        }
    };
    let mut trees = Vec::new();
    for entry in listed(&listing) {
        let dir = Path::new(&entry.path);
        let Some(commit) = entry.head.clone() else {
            continue;
        };
        if !dir.is_dir() {
            continue;
        }
        let unpushed = count(dir, &["rev-list", "--count", "HEAD", "--not", "--remotes"]).await;
        let committed = count(dir, &["log", "-1", "--format=%ct", "HEAD"]).await;
        let dirty = git(dir, &["status", "--porcelain"])
            .await
            .filter(|o| o.status.success())
            .map(|o| !o.stdout.is_empty());
        let new_commit =
            unpushed.unwrap_or(1) > 0 && committed.is_some_and(|t| u64::from(t) >= since);
        let new_tree = made_at(dir).await.is_some_and(|t| t >= since);
        if !(new_commit || (new_tree && dirty == Some(true))) {
            continue;
        }
        trees.push(LeftTree {
            worktree: entry.path,
            branch: entry.branch,
            commit,
            commits_unpushed: unpushed,
            dirty,
        });
        if trees.len() == MAX_TREES {
            break;
        }
    }
    LeftWork {
        trees,
        unread: None,
    }
}

pub(crate) struct Watch {
    began: SystemTime,
    ended: oneshot::Receiver<()>,
}

/// The relay keeps draining after `consume` stops reading, and answers once the last sender is gone.
pub(crate) fn watch(
    mut from: mpsc::Receiver<RunnerEvent>,
    report: bool,
) -> (mpsc::Receiver<RunnerEvent>, Option<Watch>) {
    if !report {
        return (from, None);
    }
    let (to, rx) = mpsc::channel::<RunnerEvent>(200);
    let (ended, ended_rx) = oneshot::channel();
    tokio::spawn(async move {
        let mut reading = Some(to);
        while let Some(ev) = from.recv().await {
            if let Some(to) = &reading {
                if to.send(ev).await.is_err() {
                    reading = None;
                }
            }
        }
        drop(reading);
        let _ = ended.send(());
    });
    let began = SystemTime::now();
    (
        rx,
        Some(Watch {
            began,
            ended: ended_rx,
        }),
    )
}

pub(crate) fn report_once_ended(
    watch: Option<Watch>,
    client: &CoreClient,
    session_id: &str,
    checkout: &str,
) {
    let Some(watch) = watch else { return };
    let client = client.clone();
    let session_id = session_id.to_string();
    let checkout = PathBuf::from(checkout);
    tokio::spawn(async move {
        let _ = tokio::time::timeout(PROCESS_END_WAIT, watch.ended).await;
        report(&client, &session_id, &checkout, watch.began).await;
    });
}

pub(crate) async fn report(
    client: &CoreClient,
    session_id: &str,
    checkout: &Path,
    since: SystemTime,
) {
    let left = read(checkout, since).await;
    let body = serde_json::to_value(&left).unwrap_or_default();
    match agent_sessions::report_left_work(client, session_id, body).await {
        Ok(()) => tracing::info!(
            "[chat {session_id}] told core what its worktrees hold: {} tree(s){}",
            left.trees.len(),
            left.unread
                .as_deref()
                .map(|u| format!(", unread: {u}"))
                .unwrap_or_default()
        ),
        Err(e) => tracing::warn!(
            "[chat {session_id}] could not tell core what its worktrees hold ({e}): {}",
            serde_json::to_string(&left).unwrap_or_default()
        ),
    }
}

#[cfg(test)]
#[path = "left_work_tests.rs"]
mod tests;
