//! ISS-2333 (FB-1631) criteria 1, 2, 4, 5 and 6: a run declared over a tree of a paired project's
//! repository, against real repositories and the daemon's own declaration path.

use super::super::cut::Cut;
use super::super::*;
use runner_platform::subagent_host::{Host, HostRead, Hosts, Running};

const MASTER: &str = "sess-a";
const PROJECT: &str = "proj-1";
const PLUGIN: &str = "proj-plugin";
const PEER: u32 = 4242;

struct MasterIn(PathBuf);
impl Hosts for MasterIn {
    fn read(&self, _pid: u32, _start: &str) -> HostRead {
        HostRead::Alive
    }
    fn above(&self, peer: u32) -> Option<Host> {
        Some(Host {
            pid: peer,
            start: "1".into(),
        })
    }
    fn running(&self, _conversation: &str) -> Running {
        Running::Unreadable
    }
    fn beneath(&self, _pid: u32, _start: &str, _ancestor: u32) -> HostRead {
        HostRead::Alive
    }
    fn cwd(&self, _pid: u32) -> Option<PathBuf> {
        Some(self.0.clone())
    }
}

fn git(dir: &Path, args: &[&str]) -> String {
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
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn repo(at: &Path, tree: &str) -> PathBuf {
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
    let bare = at.with_extension("origin.git");
    git(
        at,
        &["init", "-q", "--bare", "-b", "main", bare.to_str().unwrap()],
    );
    git(at, &["remote", "add", "origin", bare.to_str().unwrap()]);
    git(at, &["push", "-q", "origin", "main"]);
    git(at, &["remote", "set-head", "origin", "main"]);
    let linked = at.join(".claude/worktrees").join(tree);
    git(
        at,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            tree,
            linked.to_str().unwrap(),
        ],
    );
    linked
}

struct Pair {
    dir: PathBuf,
    own: PathBuf,
    own_tree: PathBuf,
    plugin: PathBuf,
    plugin_tree: PathBuf,
    stranger_tree: PathBuf,
    disabled_tree: PathBuf,
}
impl Pair {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("forge-declare-pair-{}", uuid::Uuid::new_v4()));
        let own = dir.join("own");
        let plugin = dir.join("plugin");
        let own_tree = repo(&own, "batch");
        let plugin_tree = repo(&plugin, "b-plugin");
        let stranger_tree = repo(&dir.join("stranger"), "b-stranger");
        let disabled_tree = repo(&dir.join("disabled"), "b-disabled");
        Self {
            dir,
            own,
            own_tree,
            plugin,
            plugin_tree,
            stranger_tree,
            disabled_tree,
        }
    }

    fn bindings(&self) -> String {
        serde_json::json!([
            {"projectId": PROJECT, "runnerId": "r1", "slug": "forge", "status": "online",
             "repoPath": self.own.to_string_lossy()},
            {"projectId": PLUGIN, "runnerId": "r2", "slug": "forge-plugin", "status": "online",
             "repoPath": self.plugin.to_string_lossy()},
            {"projectId": "proj-off", "runnerId": "r3", "slug": "off", "status": "disabled",
             "repoPath": self.dir.join("disabled").to_string_lossy()},
        ])
        .to_string()
    }

    async fn ctl(&self) -> Arc<Control> {
        let listed = self.bindings();
        let (core, _) = crate::test_core::fake_core_owned(move |path| match path {
            "/api/devices/me/runners" => (200, listed.clone()),
            _ => (200, "{}".to_string()),
        })
        .await;
        self.ctl_with(Some(core))
    }

    fn ctl_with(&self, core: Option<runner_transport::CoreClient>) -> Arc<Control> {
        let masters = Arc::new(crate::master::Masters::default());
        masters.remember(
            PROJECT,
            crate::master::MasterState {
                session_id: MASTER.into(),
                name: "forge-master-proj".into(),
                last_work: std::time::Instant::now(),
                last_nudge: None,
                mcp_stale_reported: false,
            },
        );
        Arc::new(Control {
            tokens: crate::session_tokens::SessionTokens::at(self.dir.join("tokens.json")),
            activity: Arc::new(runner_core::agent_activity::Activities::new()),
            masters,
            ledger: Arc::new(std::sync::Mutex::new(Some(
                runner_core::ledger::Ledger::open(&self.dir.join("ledger.db")).unwrap(),
            ))),
            boot_id: "boot-1".into(),
            config_dir: Some(self.dir.clone()),
            promises: std::sync::Mutex::new(GateMemory::default()),
            drain: Arc::new(crate::drain::Drain::new(None)),
            hosts: Arc::new(MasterIn(self.own.clone())),
            core: core.map(Arc::new),
        })
    }
}
impl Drop for Pair {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

async fn declare(ctl: &Arc<Control>, tree: &Path, cut: Option<Cut<'_>>) -> ClaimReply {
    run_declare_as(
        ctl,
        &Holder::Legacy {
            session: MASTER.into(),
        },
        Declaration {
            project_id: PROJECT,
            issue_keys: &["ISS-2324".to_string()],
            worktree_path: &tree.to_string_lossy(),
            role: None,
            requirements: &[],
            request: None,
            name: None,
            cut,
            scope: None,
            agent: None,
            seated: true,
            dry_run: false,
        },
        MASTER,
        Some(PEER),
    )
    .await
}

fn row(ctl: &Arc<Control>, run_id: &str) -> runner_core::ledger::Run {
    let held = ctl.ledger.lock().unwrap();
    held.as_ref().unwrap().run(run_id).unwrap().unwrap()
}

fn runs(ctl: &Arc<Control>) -> usize {
    let held = ctl.ledger.lock().unwrap();
    held.as_ref()
        .unwrap()
        .runs_for_master(MASTER)
        .unwrap()
        .len()
}

fn builder(tool_use: &str) -> runner_core::dispatch_gate::Dispatch {
    runner_core::dispatch_gate::Dispatch {
        agent_id: None,
        subagent_type: Some(runner_core::dispatch_gate::BUILDER.into()),
        tool_use_id: Some(tool_use.into()),
        transcript_path: None,
    }
}

#[tokio::test]
async fn a_tree_of_a_paired_repository_is_declared_naming_it_and_the_gate_lets_its_builder_start() {
    let p = Pair::new();
    let ctl = p.ctl().await;
    let undeclared = dispatch_gate_reply(&ctl, builder("toolu_0"), MASTER);
    assert!(
        !undeclared.ok,
        "a builder with nothing declared was let through: {undeclared:?}"
    );

    let reply = declare(&ctl, &p.plugin_tree, None).await;
    assert!(reply.ok, "the paired tree was refused: {reply:?}");
    let run_id = reply.job_id.clone().unwrap();
    let run = row(&ctl, &run_id);
    assert_eq!(run.project_id.as_deref(), Some(PROJECT));
    assert_eq!(
        run.tree_project.as_deref(),
        Some(PLUGIN),
        "the run does not record the repository it works in"
    );
    assert_eq!(run.repository_project(), Some(PLUGIN));
    assert_eq!(run.worktree_path, p.plugin_tree);
    let said = reply.reason.unwrap_or_default();
    assert!(said.contains("forge-plugin's repository"), "{said}");

    let gate = dispatch_gate_reply(&ctl, builder("toolu_1"), MASTER);
    assert!(gate.ok, "the gate refused the declared builder: {gate:?}");
    bind_declared(
        &ctl,
        Some("builder-1"),
        Some(runner_core::dispatch_gate::BUILDER),
        MASTER,
        runner_core::agent_activity::now_ms(),
        None,
    );
    assert_eq!(row(&ctl, &run_id).agent_id.as_deref(), Some("builder-1"));
}

#[tokio::test]
async fn a_tree_of_a_repository_this_box_is_not_bound_to_is_refused_naming_both_and_the_bind() {
    let p = Pair::new();
    let ctl = p.ctl().await;
    for tree in [&p.stranger_tree, &p.disabled_tree] {
        let reply = declare(&ctl, tree, None).await;
        assert!(!reply.ok, "{} was declared: {reply:?}", tree.display());
        let why = reply.reason.unwrap_or_default();
        let theirs = runner_workspace::worktree::repository_of(tree)
            .await
            .unwrap();
        let ours = runner_workspace::worktree::repository_of(&p.own)
            .await
            .unwrap();
        assert!(why.contains(&*theirs.to_string_lossy()), "{why}");
        assert!(why.contains(&*ours.to_string_lossy()), "{why}");
        assert!(why.contains("forge-runner bind <its slug> --path"), "{why}");
        assert!(why.contains("Nothing was recorded"), "{why}");
    }
    let unread = p.ctl_with(None);
    let reply = declare(&unread, &p.plugin_tree, None).await;
    assert!(
        !reply.ok,
        "a pair was taken with no bindings read: {reply:?}"
    );
    assert!(
        reply
            .reason
            .unwrap_or_default()
            .contains("no pair can be confirmed"),
        "refused for another reason"
    );
    assert_eq!(runs(&ctl) + runs(&unread), 0);
}

#[tokio::test]
async fn a_tree_cut_inside_a_paired_checkout_is_cut_in_that_repository() {
    let p = Pair::new();
    let ctl = p.ctl().await;
    let tree = p.plugin.join(".claude/worktrees/iss-2324-plugin");
    let cut = Cut {
        branch: "iss-2324-plugin",
        from: None,
    };
    let reply = declare(&ctl, &tree, Some(cut)).await;
    assert!(reply.ok, "{reply:?}");
    assert_eq!(
        runner_workspace::worktree::repository_of(&tree).await,
        runner_workspace::worktree::repository_of(&p.plugin).await,
        "the tree was not cut in the paired repository"
    );
    let run = row(&ctl, &reply.job_id.unwrap());
    assert_eq!(run.tree_project.as_deref(), Some(PLUGIN));
    assert_eq!(run.worktree_base.as_deref(), Some("origin/main"));
    assert_eq!(
        run.worktree_origin,
        runner_core::ledger::TreeOrigin::Created
    );
}

#[tokio::test]
async fn a_tree_of_the_masters_own_repository_is_declared_as_before_beside_a_pair() {
    let p = Pair::new();
    let ctl = p.ctl().await;
    let adopted = declare(&ctl, &p.own_tree, None).await;
    assert!(adopted.ok, "{adopted:?}");
    let run_id = adopted.job_id.unwrap();
    assert_eq!(row(&ctl, &run_id).tree_project, None);
    ctl.ledger
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .end_run(&run_id, "master", "done")
        .unwrap();

    let tree = p.own.join(".claude/worktrees/iss-7");
    let cut = Cut {
        branch: "iss-7",
        from: Some("main"),
    };
    let reply = declare(&ctl, &tree, Some(cut)).await;
    assert!(reply.ok, "{reply:?}");
    assert_eq!(
        runner_workspace::worktree::repository_of(&tree).await,
        runner_workspace::worktree::repository_of(&p.own).await
    );
    let run = row(&ctl, &reply.job_id.unwrap());
    assert_eq!(run.tree_project, None);
    assert_eq!(run.worktree_base.as_deref(), Some("origin/main"));
}
