//! The one way the runner reads git: a non-interactive child in `dir`, killed
//! with its caller, whose failure is `None` rather than an error to plumb.

use std::path::Path;
use std::process::{Output, Stdio};

use tokio::process::Command;

/// How long a read of git may take before it and everything it started are killed.
pub const GIT_READ_WITHIN: std::time::Duration = std::time::Duration::from_secs(120);

pub async fn git(dir: &Path, args: &[&str]) -> Option<Output> {
    output_bounded(
        non_interactive(Command::new("git").args(args).current_dir(dir)),
        GIT_READ_WITHIN,
    )
    .await
    .ok()?
    .ok()
}

/// A child that outran the bound [`output_bounded`] gave it, and was killed with its group.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Outran;

/// Run `cmd` for `within` at most, answering its output. The child leads a process group of its
/// own, and a child that outruns the bound is killed WITH its group and reaped: `kill_on_drop`
/// alone ends git and leaves the credential helper git started (`forge-runner git-credential`,
/// `glab`) running for days, every one of them standing in the runner's service cgroup (ISS-2257).
/// The kill is said. The answer has the shape of `tokio::time::timeout(within, cmd.output())`, so a
/// caller tells the bound from a spawn failure as before.
pub async fn output_bounded(
    cmd: &mut Command,
    within: std::time::Duration,
) -> Result<std::io::Result<Output>, Outran> {
    #[cfg(unix)]
    cmd.process_group(0);
    cmd.stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => return Ok(Err(e)),
    };
    let pid = child.id();
    match tokio::time::timeout(within, child.wait_with_output()).await {
        Ok(out) => {
            // a helper the finished child left behind is not left to outlive it
            #[cfg(unix)]
            if let Some(pid) = pid {
                kill_group(pid);
            }
            Ok(out)
        }
        Err(_) => {
            #[cfg(unix)]
            if let Some(pid) = pid {
                kill_group(pid);
            }
            tracing::warn!(
                "[git] a child outran its {within:?} bound and was killed with its group (pid {pid:?})"
            );
            Err(Outran)
        }
    }
}

#[cfg(unix)]
fn kill_group(pid: u32) {
    use nix::sys::signal::{killpg, Signal};
    // ESRCH: the group is already gone, which is what was asked
    let _ = killpg(nix::unistd::Pid::from_raw(pid as i32), Signal::SIGKILL);
}

/// Make `cmd`, a git child, one that can never wait on a person: stdin closed,
/// no terminal prompt, no askpass program (an empty `GIT_ASKPASS` also stops
/// git falling back to `SSH_ASKPASS`), Git Credential Manager told not to open
/// a dialog, and the child killed when its caller's future is dropped. A timeout
/// around it still leaves the credential helper git started: bound a call that
/// reaches a remote with [`output_bounded`]. A credential git needs and has not
/// got is then a refusal it prints at once, never a prompt nobody answers.
pub fn non_interactive(cmd: &mut Command) -> &mut Command {
    cmd.stdin(Stdio::null())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ASKPASS", "")
        .env("GCM_INTERACTIVE", "never")
        .kill_on_drop(true)
}

/// Trimmed stdout of a successful git call, or `None` when it failed or said nothing.
pub async fn git_line(dir: &Path, args: &[&str]) -> Option<String> {
    let out = git(dir, args).await?;
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (out.status.success() && !s.is_empty()).then_some(s)
}

/// `origin`'s URL as git itself reaches it: `remote get-url` applies `url.*.insteadOf`, so this is
/// what `ls-remote origin` and a clone talk to. Bind's check and the head read both take it from
/// here, so a checkout one accepts is never one the other reads under another name.
pub async fn origin_url(dir: &Path) -> Option<String> {
    git_line(dir, &["remote", "get-url", "origin"]).await
}

/// `text` with the userinfo of every `scheme://user[:password]@host` in it removed, so a token a
/// checkout was cloned with never leaves this box in an origin or an error naming one. An
/// scp-style `git@host:path` carries a user and never a password, and is left as it is.
pub fn strip_userinfo(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find("://") {
        let (before, after) = rest.split_at(at + 3);
        out.push_str(before);
        let authority_end = after
            .find(|c: char| c == '/' || c.is_whitespace() || matches!(c, ')' | '\'' | '"' | '`'))
            .unwrap_or(after.len());
        let authority = &after[..authority_end];
        match authority.rfind('@') {
            Some(i) => out.push_str(&authority[i + 1..]),
            None => out.push_str(authority),
        }
        rest = &after[authority_end..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::strip_userinfo;
    #[cfg(unix)]
    use super::{Command, Path};

    /// `cmd`, bounded, outruns its bound, and the helper whose pid `cmd` wrote to `pidfile` is
    /// gone with it.
    #[cfg(unix)]
    async fn assert_helper_killed_with(cmd: &mut tokio::process::Command, pidfile: &Path) {
        let err = super::output_bounded(cmd, std::time::Duration::from_millis(600))
            .await
            .unwrap_err();
        assert_eq!(err, super::Outran);
        let helper: i32 = std::fs::read_to_string(pidfile)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        let mut gone = false;
        for _ in 0..50 {
            // a killed child is a zombie until its parent reaps it: the group's init does
            gone = !Path::new(&format!("/proc/{helper}/cmdline")).exists()
                || std::fs::read_to_string(format!("/proc/{helper}/stat"))
                    .map_or(true, |s| s.contains(") Z "));
            if gone {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert!(gone, "the helper {helper} outlived its caller's bound");
    }

    #[cfg(unix)]
    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("forge-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_helper_that_never_exits_is_killed_with_its_group() {
        let dir = scratch("credkill");
        let pidfile = dir.join("helper.pid");
        // `git` stands in as sh: it starts a helper that outlives it, and waits on it for ever
        let mut cmd = tokio::process::Command::new("sh");
        cmd.arg("-c")
            .arg(format!("sleep 300 & echo $! > {}; wait", pidfile.display()));
        assert_helper_killed_with(&mut cmd, &pidfile).await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_git_call_to_a_remote_that_never_answers_leaves_no_helper() {
        let dir = scratch("remotekill");
        let pidfile = dir.join("helper.pid");
        // the transport git starts for the remote never answers, as a stuck credential helper does
        let ssh = format!("sh -c 'sleep 300 & echo $! > {}; wait'", pidfile.display());
        let mut cmd = Command::new("git");
        super::non_interactive(
            cmd.args(["-c", &format!("core.sshCommand={ssh}")])
                .args(["ls-remote", "ssh://forge.invalid/repo.git"])
                .current_dir(&dir),
        );
        assert_helper_killed_with(&mut cmd, &pidfile).await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn userinfo_is_removed_from_every_url_and_nothing_else() {
        let cases = [
            (
                "https://x-access-token:ghp_x@github.com/org/repo.git",
                "https://github.com/org/repo.git",
            ),
            (
                "https://tok@github.com/org/repo",
                "https://github.com/org/repo",
            ),
            (
                "ssh://git@host:22/org/repo.git",
                "ssh://host:22/org/repo.git",
            ),
            ("git@github.com:org/repo.git", "git@github.com:org/repo.git"),
            ("/srv/git/repo.git", "/srv/git/repo.git"),
            ("file:///srv/git/repo.git", "file:///srv/git/repo.git"),
            (
                "in /w (https://u:p@h.io/a) failed: 'https://u:p@h.io/a'",
                "in /w (https://h.io/a) failed: 'https://h.io/a'",
            ),
            ("https://h.io", "https://h.io"),
            ("https://u:p@h.io", "https://h.io"),
            ("", ""),
        ];
        for (given, want) in cases {
            assert_eq!(strip_userinfo(given), want, "{given}");
        }
    }
}
