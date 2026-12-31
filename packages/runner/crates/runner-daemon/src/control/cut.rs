//! `run declare --cut`: the box cuts the run's tree itself, so the ledger can say the run created
//! it and its release may give it back (ISS-1016).
//!
//! A declaration without `--cut` names a tree that already stands, and the run adopts it: its
//! close, the release sweep and the worktree reaper all leave it as it was. Before this, every
//! declared tree was released as the run's own, and a master that declared a run over its batch
//! tree to read one secret had the tree removed at the run's close (FB-522). Whether a standing
//! tree was cut for the run or is somebody's work cannot be read off the tree, so the only tree a
//! release takes is one this box itself cut for the run.

use std::path::Path;

use runner_platform::git::{
    git, git_line, non_interactive, origin_url, output_bounded, strip_userinfo,
};

/// The branch a declaration asks its tree to be cut on, and the ref to cut it from.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Cut<'a> {
    pub branch: &'a str,
    /// The remote's default branch (`origin/HEAD`) where none is named.
    pub from: Option<&'a str>,
}

/// How long the fetch of the base a cut starts from may take before the declaration is refused.
const FETCH_WITHIN: std::time::Duration = std::time::Duration::from_secs(60);

/// The ref a cut starts from, which is also the base its release reads the run's work against.
/// A branch is origin's, fetched first: masters land by pushing from their batch trees, so the
/// checkout's local branch of that name never moves, and a tree cut from it starts behind the work
/// it lands on (ISS-2409). One that cannot be fetched is refused, never cut from the local copy. A
/// commit sha, a tag, a full ref or another remote's branch is taken as given. With none named,
/// the base is the remote's default branch as `origin/HEAD` names it after a fetch; a checkout
/// with no such ref is refused rather than cut from wherever its `HEAD` is: a base nobody named is
/// one the release could not read landed work against, and every tree cut from it would be kept.
async fn start(checkout: &Path, cut: Cut<'_>) -> Result<String, String> {
    let Some(from) = cut.from else {
        if origin_url(checkout).await.is_none() {
            return Err(no_default(checkout));
        }
        fetch(checkout, "origin's default branch", &["origin"]).await?;
        return default_branch(checkout).await;
    };
    let Some(branch) = origin_branch(checkout, from).await else {
        return Ok(from.to_string());
    };
    let refspec = format!("+refs/heads/{branch}:refs/remotes/origin/{branch}");
    fetch(
        checkout,
        &format!("`--from {from}`, origin's branch {branch},"),
        &["origin", &refspec],
    )
    .await?;
    Ok(format!("origin/{branch}"))
}

/// The branch of origin's that `from` names, or `None` for a ref a cut takes as given.
async fn origin_branch<'a>(checkout: &Path, from: &'a str) -> Option<&'a str> {
    if let Some(branch) = from.strip_prefix("origin/") {
        return Some(branch);
    }
    if from.starts_with("refs/") || is_ref(checkout, &format!("refs/tags/{from}")).await {
        return None;
    }
    let hex = (7..=40).contains(&from.len()) && from.bytes().all(|b| b.is_ascii_hexdigit());
    if hex && !is_ref(checkout, &format!("refs/heads/{from}")).await {
        return None;
    }
    let remote = from.split_once('/').map(|(remote, _)| remote);
    if let Some(remote) = remote {
        let remotes = git_line(checkout, &["remote"]).await.unwrap_or_default();
        if remotes.lines().any(|r| r == remote) {
            return None;
        }
    }
    Some(from)
}

async fn is_ref(checkout: &Path, name: &str) -> bool {
    git(checkout, &["show-ref", "--verify", "--quiet", name])
        .await
        .is_some_and(|out| out.status.success())
}

async fn fetch(checkout: &Path, what: &str, args: &[&str]) -> Result<(), String> {
    let mut cmd = tokio::process::Command::new("git");
    non_interactive(
        cmd.current_dir(checkout)
            .args(["fetch", "--quiet", "--no-tags"])
            .args(args),
    );
    let typed = format!("git fetch {}", args.join(" "));
    let failed = match output_bounded(&mut cmd, FETCH_WITHIN).await {
        Ok(Ok(out)) if out.status.success() => return Ok(()),
        Ok(Ok(out)) => strip_userinfo(String::from_utf8_lossy(&out.stderr).trim()),
        Ok(Err(e)) => format!("git could not be started: {e}"),
        Err(_) => format!("it did not finish within {}s", FETCH_WITHIN.as_secs()),
    };
    Err(format!(
        "{what} is the base this tree would be cut from, and a run's tree is cut from origin's \
         copy of a branch, never the checkout's local one, which a landing by push leaves behind. \
         `{typed}` in {} failed: {failed}. Push the branch to origin; or, to cut from a branch \
         only this checkout holds (a batch branch), name it `--from refs/heads/<branch>`, which \
         like a sha or another remote's ref is cut from as given. Nothing was cut and nothing was \
         recorded",
        checkout.display()
    ))
}

async fn default_branch(checkout: &Path) -> Result<String, String> {
    git_line(
        checkout,
        &[
            "symbolic-ref",
            "--quiet",
            "--short",
            "refs/remotes/origin/HEAD",
        ],
    )
    .await
    .ok_or_else(|| no_default(checkout))
}

fn no_default(checkout: &Path) -> String {
    format!(
        "{} names no default branch for `origin` (`refs/remotes/origin/HEAD`), so there is no \
         base to cut from and to read the run's landed work against. Name it with `--from <ref>`, \
         the branch this run's work lands on. Nothing was recorded",
        checkout.display()
    )
}

/// Why `worktree` cannot be cut from `checkout` for a run, or `None`.
pub(crate) fn cut_refusal(worktree: &str, checkout: Option<&Path>) -> Option<String> {
    let path = Path::new(worktree);
    if !path.is_absolute() {
        return Some(format!(
            "`{worktree}` is not an absolute path, and the tree a run works in is named by one: the \
             brief and the release read it from any directory. Nothing was recorded"
        ));
    }
    if path.exists() {
        return Some(format!(
            "{worktree} already exists, so it cannot be cut for this run. Declare it without \
             `--cut` to adopt it — an adopted tree is left in place when the run ends — or name a \
             path that does not exist yet. Nothing was recorded"
        ));
    }
    if checkout.is_none() {
        return Some(format!(
            "this box could not read the checkout of the master pane that declared, so it has no \
             repository to cut {worktree} from. Cut it with `git worktree add` and declare it \
             without `--cut`: it is then adopted, and left in place when the run ends. Nothing \
             was recorded"
        ));
    }
    None
}

/// The base a tree was cut from, as its release reads landed work against it, and the commit that
/// base named at the cut.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CutFrom {
    pub base: String,
    pub commit: String,
}

impl CutFrom {
    /// What the declaration's answer says of the cut.
    pub(crate) fn said(&self, worktree: &str, branch: &str) -> String {
        format!(
            "the tree at {worktree} was cut on new branch {branch} from {} at {}",
            self.base, self.commit
        )
    }
}

/// Cut `worktree` on a new branch from `checkout`, and answer what it was cut from; or say why it
/// was not cut.
pub(crate) async fn cut_tree(
    checkout: &Path,
    worktree: &str,
    cut: Cut<'_>,
) -> Result<CutFrom, String> {
    let from = start(checkout, cut).await?;
    let typed = format!("git worktree add -b {} {worktree} {from}", cut.branch);
    match git(
        checkout,
        &["worktree", "add", "-b", cut.branch, worktree, &from],
    )
    .await
    {
        Some(out) if out.status.success() => {
            let commit = git_line(Path::new(worktree), &["rev-parse", "HEAD"])
                .await
                .unwrap_or_else(|| "a commit its tree could not read back".into());
            Ok(CutFrom { base: from, commit })
        }
        Some(out) => Err(format!(
            "`{typed}` in {} failed: {}. Nothing was recorded",
            checkout.display(),
            String::from_utf8_lossy(&out.stderr).trim()
        )),
        None => Err(format!(
            "`{typed}` could not be started in {}. Nothing was recorded",
            checkout.display()
        )),
    }
}

/// Take back a tree this declaration cut and then could not record: nothing was written in it,
/// so its directory and its new branch go, and what git said about either is logged.
pub(crate) async fn uncut_tree(checkout: &Path, worktree: &str, branch: &str) {
    for args in [
        &["worktree", "remove", "--force", worktree][..],
        &["branch", "-D", branch][..],
    ] {
        match git(checkout, args).await {
            Some(out) if out.status.success() => {}
            Some(out) => tracing::warn!(
                "[control] the tree cut at {worktree} for a declaration that was not recorded \
                 could not be taken back: `git {}` said {}",
                args.join(" "),
                String::from_utf8_lossy(&out.stderr).trim()
            ),
            None => tracing::warn!(
                "[control] the tree cut at {worktree} for a declaration that was not recorded \
                 could not be taken back: `git {}` could not be started",
                args.join(" ")
            ),
        }
    }
}

#[cfg(test)]
#[path = "cut_tests.rs"]
mod tests;
