//! ISS-2409 c4 on a box whose global git config is empty.

use super::{identity_for, AGENT_NAME};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

struct NoIdentityBox {
    dir: PathBuf,
    global: PathBuf,
    repo: PathBuf,
    tree: PathBuf,
}

impl NoIdentityBox {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("forge-git-identity-{}", uuid::Uuid::new_v4()));
        let repo = dir.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let global = dir.join("gitconfig");
        std::fs::write(&global, "").unwrap();
        let b = Self {
            tree: repo.join(".claude/worktrees/iss-1"),
            dir,
            global,
            repo,
        };
        b.ok(&b.repo, &[], &["init", "-q", "-b", "main"]);
        b.commit_as_seed(&b.repo, "one");
        b.ok(&b.repo, &[], &["branch", "work"]);
        b.commit_as_seed(&b.repo, "two");
        let tree = b.tree.to_str().unwrap().to_string();
        b.ok(
            &b.repo,
            &[],
            &["worktree", "add", "-q", "-b", "iss-1", &tree, "work"],
        );
        b
    }

    fn git_env(&self) -> Vec<(&str, &str)> {
        vec![
            ("HOME", self.dir.to_str().unwrap()),
            ("GIT_CONFIG_GLOBAL", self.global.to_str().unwrap()),
            ("GIT_CONFIG_NOSYSTEM", "1"),
        ]
    }

    fn run(&self, dir: &Path, pane: &[(String, String)], args: &[&str]) -> Output {
        let mut cmd = Command::new("git");
        cmd.arg("-C").arg(dir).args(args);
        for var in [
            "GIT_AUTHOR_NAME",
            "GIT_AUTHOR_EMAIL",
            "GIT_COMMITTER_NAME",
            "GIT_COMMITTER_EMAIL",
            "EMAIL",
        ] {
            cmd.env_remove(var);
        }
        for (k, v) in self.git_env() {
            cmd.env(k, v);
        }
        for (k, v) in pane {
            cmd.env(k, v);
        }
        cmd.output().unwrap()
    }

    fn ok(&self, dir: &Path, pane: &[(String, String)], args: &[&str]) -> String {
        let out = self.run(dir, pane, args);
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn commit_as_seed(&self, dir: &Path, msg: &str) {
        self.ok(
            dir,
            &[],
            &[
                "-c",
                "user.name=Seed",
                "-c",
                "user.email=seed@example.test",
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                msg,
            ],
        );
    }

    fn pane_env(&self, checkout: &Path) -> Vec<(String, String)> {
        identity_for(checkout, &self.git_env())
    }
}

impl Drop for NoIdentityBox {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn a_cut_tree_commits_and_rebases_a_pick_on_a_box_with_no_git_identity() {
    let b = NoIdentityBox::new();
    std::fs::write(b.tree.join("f"), "x").unwrap();
    b.ok(&b.tree, &[], &["add", "f"]);
    let bare = b.run(&b.tree, &[], &["commit", "-q", "-m", "work"]);
    assert!(!bare.status.success(), "this box resolved an identity");

    let pane = b.pane_env(&b.repo);
    b.ok(&b.tree, &pane, &["commit", "-q", "-m", "work"]);
    b.ok(&b.tree, &pane, &["rebase", "-q", "main"]);
    assert_eq!(
        b.ok(&b.tree, &pane, &["rev-parse", "HEAD~1"]),
        b.ok(&b.repo, &[], &["rev-parse", "main"]),
        "the pick was not rebased onto main"
    );
    let who = b.ok(&b.tree, &pane, &["log", "-1", "--format=%cn|%ce"]);
    assert!(
        who.starts_with(&format!("{AGENT_NAME}|forge-agent@")) && who.ends_with(".invalid"),
        "{who}"
    );
}

#[test]
fn a_repositorys_own_identity_is_never_overridden() {
    let b = NoIdentityBox::new();
    b.ok(&b.repo, &[], &["config", "user.name", "Repo Owner"]);
    let half = b.pane_env(&b.repo);
    assert!(
        half.iter().all(|(k, _)| k.ends_with("_EMAIL")),
        "a configured name was stood in for: {half:?}"
    );
    b.ok(
        &b.repo,
        &[],
        &["config", "user.email", "owner@example.test"],
    );
    let pane = b.pane_env(&b.repo);
    assert!(pane.is_empty(), "{pane:?}");
    b.ok(
        &b.tree,
        &pane,
        &["commit", "-q", "--allow-empty", "-m", "mine"],
    );
    assert_eq!(
        b.ok(&b.tree, &pane, &["log", "-1", "--format=%an|%ae|%cn|%ce"]),
        "Repo Owner|owner@example.test|Repo Owner|owner@example.test"
    );
}
