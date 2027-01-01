//! ISS-2333 criterion 3: a run over a paired project's tree is released in that repository.

use super::*;
use runner_core::ledger::{NewRun, TreeOrigin};
use runner_platform::error::Result;
use std::path::{Path, PathBuf};

struct Fakes;
#[async_trait::async_trait]
impl recovery::ProcessLiveness for Fakes {
    async fn is_gone(&self, _pid: u32) -> bool {
        true
    }
}
#[async_trait::async_trait]
impl terminate::ProcessGroup for Fakes {
    async fn kill(&self, _pid: u32) -> runner_core::inflight::Reaped {
        runner_core::inflight::Reaped::NotFound
    }
}
#[async_trait::async_trait]
impl close_loop::RunCloser for Fakes {
    async fn close(
        &self,
        _id: &str,
        _outcome: runner_transport::run_sessions::Outcome,
        _detail: &str,
        _checkpoint: Option<serde_json::Value>,
    ) -> Result<()> {
        Ok(())
    }
}
#[async_trait::async_trait]
impl close_loop::SessionReader for Fakes {
    async fn is_terminal(&self, _id: &str) -> Result<bool> {
        Ok(true)
    }
}
#[async_trait::async_trait]
impl close_loop::LeaseKeeper for Fakes {
    async fn release(&self, _p: Option<&str>, _s: Option<&str>, _k: &str) -> Result<()> {
        Ok(())
    }
    async fn is_returned(&self, _p: Option<&str>, _s: Option<&str>, _k: &str) -> Result<bool> {
        Ok(true)
    }
}

fn git(dir: &Path, args: &[&str]) {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn repo(at: &Path) {
    std::fs::create_dir_all(at).unwrap();
    git(at, &["init", "-q", "-b", "main"]);
    git(
        at,
        &[
            "-c",
            "user.email=t@t",
            "-c",
            "user.name=t",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "one",
        ],
    );
}

struct Box_ {
    dir: PathBuf,
    own: PathBuf,
    plugin: PathBuf,
    led: Ledger,
}
impl Box_ {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("forge-release-pair-{}", uuid::Uuid::new_v4()));
        let (own, plugin) = (dir.join("own"), dir.join("plugin"));
        repo(&own);
        repo(&plugin);
        let led = Ledger::open(&dir.join("ledger.db")).unwrap();
        Self {
            dir,
            own,
            plugin,
            led,
        }
    }

    fn declare(&mut self, branch: &str, origin: TreeOrigin) -> (String, PathBuf) {
        let tree = self.plugin.join(".claude/worktrees").join(branch);
        git(
            &self.plugin,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                branch,
                tree.to_str().unwrap(),
                "main",
            ],
        );
        let run_id = format!("run-{branch}");
        self.led
            .create_run_group(NewRun {
                run_id: run_id.clone(),
                project_id: "proj-1".into(),
                master_session_id: "master-1".into(),
                worktree_path: tree.clone(),
                boot_id: "boot-1".into(),
                issue_keys: vec!["ISS-2324".into()],
                role: None,
                requirements: Vec::new(),
                request: None,
                name: None,
                worktree_origin: origin,
                worktree_base: (origin == TreeOrigin::Created).then(|| "main".to_string()),
                tree_project: Some("proj-plugin".into()),
            })
            .unwrap();
        self.led.end_run(&run_id, "master", "done").unwrap();
        (run_id, tree)
    }

    fn served(&self) -> Vec<runners::MeRunner> {
        serde_json::from_value(serde_json::json!([
            {"projectId": "proj-1", "runnerId": "r1", "slug": "forge", "status": "online",
             "repoPath": self.own.to_string_lossy()},
            {"projectId": "proj-plugin", "runnerId": "r2", "slug": "forge-plugin",
             "status": "online", "repoPath": self.plugin.to_string_lossy()},
        ]))
        .unwrap()
    }

    async fn release(&mut self, run_id: &str) {
        let run = self.led.run(run_id).unwrap().unwrap();
        let r = recovery::Recovered {
            run_id: run_id.to_string(),
            project_id: run.project_id.clone(),
            repository_project: run.repository_project().map(str::to_string),
            session_id: None,
            state: close_loop::state(&self.led, run_id).unwrap(),
            release: Some("done".into()),
            standing_said: false,
            exit: None,
            owed_death_report: false,
        };
        let served = self.served();
        let cfg = Config::default();
        let world = Reclaim {
            served: &served,
            cfg: &cfg,
            procs: &Fakes,
            killer: &Fakes,
            closer: &Fakes,
        };
        release_held_tree(&mut self.led, &r, "done", "boot-1", &world, &Fakes, &Fakes).await;
    }
}
impl Drop for Box_ {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[tokio::test]
async fn a_paired_run_is_released_in_the_paired_repository_and_keeps_what_is_not_its_to_take() {
    let mut b = Box_::new();
    let (landed, landed_tree) = b.declare("iss-landed", TreeOrigin::Created);
    let (unsaved, unsaved_tree) = b.declare("iss-unsaved", TreeOrigin::Created);
    std::fs::write(unsaved_tree.join("half.txt"), "not landed").unwrap();
    let (adopted, adopted_tree) = b.declare("b-plugin", TreeOrigin::Adopted);

    b.release(&landed).await;
    assert!(
        !landed_tree.exists(),
        "a tree cut for the run, its work all on the paired repository's main, was not given back"
    );
    b.release(&unsaved).await;
    assert!(
        unsaved_tree.join("half.txt").exists(),
        "a tree holding work on no remote was taken"
    );
    b.release(&adopted).await;
    assert!(
        adopted_tree.exists(),
        "a tree the run did not create was taken"
    );
}
