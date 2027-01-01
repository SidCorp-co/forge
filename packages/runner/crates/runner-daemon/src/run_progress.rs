//! What a run's checkout says of its work: HEAD commit time, newest uncommitted write, unpushed commits (ISS-2136, ISS-2284 c30).

use std::path::Path;
use std::time::{Duration, UNIX_EPOCH};

use runner_transport::run_verdict::{Worktree, PROGRESS_MAX};

const GIT_WITHIN: Duration = Duration::from_secs(10);
const CHANGED_PATHS: usize = 500;

pub async fn worktree(path: &Path, now_ms: i64) -> Option<Worktree> {
    if !path.is_dir() {
        return None;
    }
    let commit = git(path, &["log", "-1", "--format=%ct", "HEAD"])
        .await
        .and_then(|out| out.trim().parse::<i64>().ok())
        .map(|secs| ago(now_ms, secs.saturating_mul(1000)));
    let porcelain = git(
        path,
        &["status", "--porcelain", "-z", "--untracked-files=all"],
    )
    .await?;
    let changed = newest_write(path, &porcelain);
    Some(Worktree {
        commit_ago_ms: commit,
        changed_ago_ms: changed.map(|at| ago(now_ms, at)),
        unpushed_commits: unpushed(path).await.map(|n| n.min(PROGRESS_MAX)),
        changed_files: Some(
            u64::try_from(entries(&porcelain))
                .unwrap_or(u64::MAX)
                .min(PROGRESS_MAX),
        ),
    })
}

/// How many paths `git status --porcelain -z` names: a rename or copy carries its old path as a second field.
fn entries(porcelain: &str) -> usize {
    let mut fields = porcelain.split('\0').filter(|e| !e.is_empty());
    let mut n = 0;
    while let Some(entry) = fields.next() {
        if entry.starts_with('R') || entry.starts_with('C') {
            fields.next();
        }
        n += 1;
    }
    n
}

fn newest_write(root: &Path, porcelain: &str) -> Option<i64> {
    let mut entries = porcelain.split('\0').filter(|e| !e.is_empty());
    let mut newest = None;
    let mut seen = 0;
    while let Some(entry) = entries.next() {
        let Some(rel) = entry.get(3..) else { continue };
        if entry.starts_with('R') || entry.starts_with('C') {
            entries.next();
        }
        let at = std::fs::symlink_metadata(root.join(rel))
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .and_then(|d| i64::try_from(d.as_millis()).ok());
        newest = newest.max(at);
        seen += 1;
        if seen >= CHANGED_PATHS {
            break;
        }
    }
    newest
}

async fn git(path: &Path, args: &[&str]) -> Option<String> {
    let mut cmd = tokio::process::Command::new("git");
    cmd.arg("-C")
        .arg(path)
        .args(args)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    let out = tokio::time::timeout(GIT_WITHIN, cmd.output())
        .await
        .ok()?
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

pub async fn unpushed(path: &Path) -> Option<u64> {
    git(path, &["rev-list", "--count", "HEAD", "--not", "--remotes"])
        .await
        .and_then(|out| out.trim().parse().ok())
}

pub async fn changed(path: &Path) -> Option<usize> {
    git(path, &["status", "--porcelain", "--untracked-files=all"])
        .await
        .map(|out| out.lines().count())
}

fn ago(now: i64, at: i64) -> u64 {
    u64::try_from(now.saturating_sub(at)).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(dir: &Path, args: &[&str]) {
        let ok = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_AUTHOR_DATE", "1790000000 +0000")
            .env("GIT_COMMITTER_DATE", "1790000000 +0000")
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@t")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@t")
            .status()
            .unwrap()
            .success();
        assert!(ok, "git {args:?}");
    }

    #[tokio::test]
    async fn a_checkout_says_when_it_last_committed_and_when_it_was_last_written() {
        let dir = std::env::temp_dir().join(format!("worktree-signs-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        sh(&dir, &["init", "-q"]);
        std::fs::write(dir.join("a.txt"), "a").unwrap();
        sh(&dir, &["add", "a.txt"]);
        sh(&dir, &["commit", "-q", "-m", "a"]);
        let now = 1_790_000_600_000;
        let clean = worktree(&dir, now).await.expect("a git checkout is read");
        assert_eq!(clean.commit_ago_ms, Some(600_000));
        assert_eq!(
            clean.changed_ago_ms, None,
            "a clean checkout names no change"
        );
        assert_eq!(
            clean.changed_files,
            Some(0),
            "a clean checkout counts no file"
        );
        assert_eq!(
            clean.unpushed_commits,
            Some(1),
            "a commit on no remote is counted"
        );

        std::fs::write(dir.join("b.txt"), "b").unwrap();
        let wall = runner_core::agent_activity::now_ms();
        let dirty = worktree(&dir, wall).await.unwrap();
        assert!(
            dirty.changed_ago_ms.is_some_and(|ms| ms < 60_000),
            "{dirty:?}"
        );
        sh(&dir, &["mv", "a.txt", "c.txt"]);
        let moved = worktree(&dir, wall).await.unwrap();
        assert_eq!(
            moved.changed_files,
            Some(2),
            "a rename counts as one path beside the untracked one: {moved:?}"
        );

        assert_eq!(worktree(&dir.join("missing"), now).await, None);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
