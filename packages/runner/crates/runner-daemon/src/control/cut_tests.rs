//! `run declare` over a tree that stands, and with `--cut`, against a real repository and the
//! daemon's own declaration path (ISS-1016).

use super::super::*;
use super::Cut;
use runner_core::ledger::TreeOrigin;
use runner_platform::subagent_host::{Host, HostRead, Hosts, Running};

const MASTER: &str = "sess-a";
const PROJECT: &str = "proj-1";
/// The pid of the process that declares, as the control socket reads its peer.
const PEER: u32 = 4242;

/// A process table whose every Claude Code process works in one checkout: the master's.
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

/// A scratch directory holding a repository with one commit and the master's own batch tree at
/// `<repo>/.claude/worktrees/batch-iss-82`, removed when the test ends.
struct Box_ {
    dir: PathBuf,
    repo: PathBuf,
    batch: PathBuf,
}
impl Box_ {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("forge-declare-cut-{}", uuid::Uuid::new_v4()));
        let repo = dir.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        git(
            &repo,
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
        let bare = dir.join("origin.git");
        git(
            &dir,
            &["init", "-q", "--bare", "-b", "main", bare.to_str().unwrap()],
        );
        git(&repo, &["remote", "add", "origin", bare.to_str().unwrap()]);
        git(&repo, &["push", "-q", "origin", "main"]);
        git(&repo, &["remote", "set-head", "origin", "main"]);
        let batch = repo.join(".claude/worktrees/batch-iss-82");
        git(
            &repo,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "batch",
                batch.to_str().unwrap(),
            ],
        );
        Self { dir, repo, batch }
    }

    fn ctl(&self, hosts: Arc<dyn Hosts>) -> Arc<Control> {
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
            hosts,
            core: None,
        })
    }

    fn land_on_origin(&self, branch: &str) -> String {
        let other = self.dir.join(format!("other-{}", uuid::Uuid::new_v4()));
        let bare = self.dir.join("origin.git");
        git(
            &self.dir,
            &[
                "clone",
                "-q",
                bare.to_str().unwrap(),
                other.to_str().unwrap(),
            ],
        );
        git(&other, &["checkout", "-q", "-B", branch]);
        git(
            &other,
            &[
                "-c",
                "user.email=t@t",
                "-c",
                "user.name=t",
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "landed",
            ],
        );
        git(&other, &["push", "-q", "origin", &format!("HEAD:{branch}")]);
        git(&other, &["rev-parse", "HEAD"])
    }

    /// The control as the box runs it for a master pane working in this repository.
    fn master_ctl(&self) -> Arc<Control> {
        self.ctl(Arc::new(MasterIn(self.repo.clone())))
    }
}
impl Drop for Box_ {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

async fn declare(
    ctl: &Arc<Control>,
    key: &str,
    tree: &Path,
    cut: Option<Cut<'_>>,
    peer: Option<u32>,
) -> ClaimReply {
    declare_for(ctl, key, tree, cut, peer, (None, None)).await
}

async fn declare_for(
    ctl: &Arc<Control>,
    key: &str,
    tree: &Path,
    cut: Option<Cut<'_>>,
    peer: Option<u32>,
    (scope, agent): (Option<&str>, Option<&str>),
) -> ClaimReply {
    run_declare_as(
        ctl,
        &Holder::Legacy {
            session: MASTER.into(),
        },
        Declaration {
            project_id: PROJECT,
            issue_keys: &[key.to_string()],
            worktree_path: &tree.to_string_lossy(),
            role: None,
            requirements: &[],
            request: None,
            name: None,
            cut,
            scope,
            agent,
            seated: true,
            dry_run: false,
        },
        MASTER,
        peer,
    )
    .await
}

fn origin_of(ctl: &Arc<Control>, run_id: &str) -> TreeOrigin {
    let held = ctl.ledger.lock().unwrap();
    held.as_ref()
        .unwrap()
        .run(run_id)
        .unwrap()
        .unwrap()
        .worktree_origin
}

fn runs(ctl: &Arc<Control>) -> usize {
    let held = ctl.ledger.lock().unwrap();
    held.as_ref()
        .unwrap()
        .runs_for_master(MASTER)
        .unwrap()
        .len()
}

/// FB-522: the master's own batch tree, declared over to read one secret, is recorded as adopted
/// — which is what every release and the reaper then leave in place.
#[tokio::test]
async fn a_tree_that_already_stands_is_declared_adopted() {
    let b = Box_::new();
    let ctl = b.master_ctl();
    let reply = declare(&ctl, "ISS-74", &b.batch, None, Some(PEER)).await;
    assert!(reply.ok, "{reply:?}");
    assert_eq!(
        origin_of(&ctl, &reply.job_id.unwrap()),
        TreeOrigin::Adopted,
        "a tree that stood before the declaration was recorded as cut for the run"
    );
}

/// `--cut` has the box cut the tree from the master's checkout on a new branch, and the run is
/// recorded as having created it.
#[tokio::test]
async fn a_tree_cut_by_the_declaration_is_recorded_created() {
    let b = Box_::new();
    let ctl = b.master_ctl();
    let tree = b.repo.join(".claude/worktrees/iss-75");
    let cut = Cut {
        branch: "fix/iss-75",
        from: Some("main"),
    };
    let reply = declare(&ctl, "ISS-75", &tree, Some(cut), Some(PEER)).await;
    assert!(reply.ok, "{reply:?}");
    assert_eq!(
        git(&tree, &["symbolic-ref", "--short", "HEAD"]),
        "fix/iss-75"
    );
    assert_eq!(
        git(&tree, &["rev-parse", "HEAD"]),
        git(&b.repo, &["rev-parse", "main"])
    );
    let run_id = reply.job_id.unwrap();
    assert_eq!(origin_of(&ctl, &run_id), TreeOrigin::Created);
    let held = ctl.ledger.lock().unwrap();
    let run = held.as_ref().unwrap().run(&run_id).unwrap().unwrap();
    assert_eq!(
        run.worktree_base.as_deref(),
        Some("origin/main"),
        "the base the release reads landed work against was not recorded"
    );
}

#[tokio::test]
async fn a_cut_from_a_branch_starts_at_origins_commit_not_the_stale_local_one() {
    let b = Box_::new();
    let stale = git(&b.repo, &["rev-parse", "main"]);
    let landed = b.land_on_origin("main");
    assert_ne!(stale, landed);
    let ctl = b.master_ctl();
    let tree = b.repo.join(".claude/worktrees/iss-2409");
    let cut = Cut {
        branch: "iss-2409",
        from: Some("main"),
    };
    let reply = declare(&ctl, "ISS-2409", &tree, Some(cut), Some(PEER)).await;
    assert!(reply.ok, "{reply:?}");
    assert_eq!(
        git(&tree, &["rev-parse", "HEAD"]),
        landed,
        "the tree was cut from the checkout's local main"
    );
    let said = reply.reason.clone().unwrap_or_default();
    assert!(
        said.contains(&landed) && said.contains("origin/main"),
        "{said}"
    );
    let run_id = reply.job_id.unwrap();
    let held = ctl.ledger.lock().unwrap();
    let run = held.as_ref().unwrap().run(&run_id).unwrap().unwrap();
    assert_eq!(run.worktree_base.as_deref(), Some("origin/main"));
}

#[tokio::test]
async fn a_cut_from_a_sha_is_taken_as_given() {
    let b = Box_::new();
    let first = git(&b.repo, &["rev-parse", "main"]);
    b.land_on_origin("main");
    let ctl = b.master_ctl();
    let tree = b.repo.join(".claude/worktrees/iss-2410");
    let cut = Cut {
        branch: "iss-2410",
        from: Some(&first),
    };
    let reply = declare(&ctl, "ISS-2410", &tree, Some(cut), Some(PEER)).await;
    assert!(reply.ok, "{reply:?}");
    assert_eq!(git(&tree, &["rev-parse", "HEAD"]), first);
    let run_id = reply.job_id.unwrap();
    let held = ctl.ledger.lock().unwrap();
    let run = held.as_ref().unwrap().run(&run_id).unwrap().unwrap();
    assert_eq!(run.worktree_base.as_deref(), Some(first.as_str()));
}

#[tokio::test]
async fn a_cut_from_a_branch_origin_cannot_give_is_refused_and_cuts_nothing() {
    let b = Box_::new();
    git(&b.repo, &["branch", "local-only"]);
    let ctl = b.master_ctl();
    let tree = b.repo.join(".claude/worktrees/iss-2411");
    let cut = Cut {
        branch: "iss-2411",
        from: Some("local-only"),
    };
    let reply = declare(&ctl, "ISS-2411", &tree, Some(cut), Some(PEER)).await;
    assert!(!reply.ok, "{reply:?}");
    let why = reply.reason.unwrap_or_default();
    assert!(
        why.contains("origin's branch local-only")
            && why.contains("git fetch origin +refs/heads/local-only")
            && why.contains("--from refs/heads/<branch>")
            && why.contains("Nothing was cut"),
        "{why}"
    );
    assert!(!tree.exists());
    assert_eq!(git(&b.repo, &["branch", "--list", "iss-2411"]), "");
    assert_eq!(runs(&ctl), 0);

    let local = Cut {
        branch: "iss-2412",
        from: Some("refs/heads/local-only"),
    };
    let own = b.repo.join(".claude/worktrees/iss-2412");
    let reply = declare(&ctl, "ISS-2412", &own, Some(local), Some(PEER)).await;
    assert!(reply.ok, "{reply:?}");
    assert_eq!(
        git(&own, &["rev-parse", "HEAD"]),
        git(&b.repo, &["rev-parse", "local-only"])
    );
    let run_id = reply.job_id.unwrap();
    ctl.ledger
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .end_run(&run_id, "master", "done")
        .unwrap();

    git(
        &b.repo,
        &[
            "remote",
            "set-url",
            "origin",
            b.dir.join("gone.git").to_str().unwrap(),
        ],
    );
    let cut = Cut {
        branch: "iss-2411",
        from: Some("main"),
    };
    let reply = declare(&ctl, "ISS-2411", &tree, Some(cut), Some(PEER)).await;
    assert!(!reply.ok, "{reply:?}");
    let why = reply.reason.unwrap_or_default();
    assert!(
        why.contains("origin's branch main") && why.contains("git fetch origin"),
        "{why}"
    );
    assert!(!tree.exists());
    assert_eq!(runs(&ctl), 1, "a refused cut recorded a run");
}

/// With no `--from`, the base is the remote's default branch; a checkout whose `origin` names none
/// is refused naming `--from`, and nothing is cut — never a tree cut from wherever `HEAD` is, which
/// no release could read landed work against.
#[tokio::test]
async fn a_cut_with_no_base_to_name_is_refused_naming_from() {
    let b = Box_::new();
    git(&b.repo, &["remote", "remove", "origin"]);
    let ctl = b.master_ctl();
    let tree = b.repo.join(".claude/worktrees/iss-80");
    let cut = Cut {
        branch: "iss-80",
        from: None,
    };
    let reply = declare(&ctl, "ISS-80", &tree, Some(cut), Some(PEER)).await;
    assert!(!reply.ok, "{reply:?}");
    let why = reply.reason.unwrap_or_default();
    assert!(
        why.contains("--from <ref>") && why.contains("origin/HEAD"),
        "{why}"
    );
    assert!(!tree.exists());
    assert_eq!(runs(&ctl), 0);
}

/// With no `--from` and an `origin` that names its default branch, the tree is cut from it after
/// a fetch, that branch is the recorded base, and the answer names the commit (ISS-2409 c3).
#[tokio::test]
async fn a_cut_with_no_from_takes_the_remotes_default_branch_as_its_base() {
    let b = Box_::new();
    let landed = b.land_on_origin("main");
    let ctl = b.master_ctl();
    let tree = b.repo.join(".claude/worktrees/iss-81");
    let cut = Cut {
        branch: "iss-81",
        from: None,
    };
    let reply = declare(&ctl, "ISS-81", &tree, Some(cut), Some(PEER)).await;
    assert!(reply.ok, "{reply:?}");
    assert_eq!(
        git(&tree, &["rev-parse", "HEAD"]),
        landed,
        "the tree was cut from origin/main as last fetched, not as origin holds it"
    );
    let said = reply.reason.clone().unwrap_or_default();
    assert!(said.contains(&landed), "{said}");
    let run_id = reply.job_id.unwrap();
    let held = ctl.ledger.lock().unwrap();
    let run = held.as_ref().unwrap().run(&run_id).unwrap().unwrap();
    assert_eq!(run.worktree_base.as_deref(), Some("origin/main"));
}

/// A cut over a path that stands is refused by name, cuts nothing and records nothing: the tree is
/// somebody's, and the way to work in it is to adopt it.
#[tokio::test]
async fn a_cut_over_a_tree_that_stands_is_refused_and_records_nothing() {
    let b = Box_::new();
    let ctl = b.master_ctl();
    let cut = Cut {
        branch: "other",
        from: None,
    };
    let reply = declare(&ctl, "ISS-76", &b.batch, Some(cut), Some(PEER)).await;
    assert!(!reply.ok, "{reply:?}");
    let why = reply.reason.unwrap_or_default();
    assert!(
        why.contains("already exists") && why.contains("without `--cut`"),
        "{why}"
    );
    assert!(why.contains("Nothing was recorded"), "{why}");
    assert_eq!(runs(&ctl), 0);
    assert_eq!(git(&b.batch, &["symbolic-ref", "--short", "HEAD"]), "batch");
}

/// Where the master's checkout cannot be read there is no repository to cut from: refused, and
/// nothing is cut.
#[tokio::test]
async fn a_cut_with_no_checkout_to_cut_from_is_refused() {
    let b = Box_::new();
    let ctl = b.ctl(Arc::new(runner_platform::subagent_host::ProcHosts::system()));
    let tree = b.repo.join(".claude/worktrees/iss-77");
    let cut = Cut {
        branch: "iss-77",
        from: None,
    };
    let reply = declare(&ctl, "ISS-77", &tree, Some(cut), None).await;
    assert!(!reply.ok, "{reply:?}");
    assert!(
        reply
            .reason
            .unwrap_or_default()
            .contains("no repository to cut"),
        "refused for another reason"
    );
    assert!(!tree.exists());
    assert_eq!(runs(&ctl), 0);
}

/// A tree cut for a declaration the ledger then refuses is taken back with its branch, so a refused
/// declaration leaves the repository as it found it.
#[tokio::test]
async fn a_cut_the_ledger_refuses_is_taken_back() {
    let b = Box_::new();
    let ctl = b.master_ctl();
    // An unbound run of this master's: the ledger refuses the next declaration until it binds.
    assert!(declare(&ctl, "ISS-78", &b.batch, None, Some(PEER)).await.ok);
    let tree = b.repo.join(".claude/worktrees/iss-79");
    let cut = Cut {
        branch: "iss-79",
        from: Some("main"),
    };
    let reply = declare(&ctl, "ISS-79", &tree, Some(cut), Some(PEER)).await;
    assert!(!reply.ok, "{reply:?}");
    assert!(
        reply
            .reason
            .unwrap_or_default()
            .contains("no subagent has bound it"),
        "refused for another reason"
    );
    assert!(
        !tree.exists(),
        "the refused declaration's tree is still on disk"
    );
    assert_eq!(git(&b.repo, &["branch", "--list", "iss-79"]), "");
    assert_eq!(runs(&ctl), 1);
}

/// ISS-1637 criterion 6: a scope builder resumed with a new issue takes its run at declaration, no
/// Agent dispatch between, and two issues in turn bind both runs even while a plain declaration
/// still waits for a dispatch that has not come. Before this, the waiting run refused every later
/// declaration ("no subagent has bound it yet") and a resumed builder never bound any.
#[tokio::test]
async fn a_resumed_builder_binds_each_issue_in_turn_beside_an_unbound_declaration() {
    let b = Box_::new();
    let ctl = b.master_ctl();
    let waiting = declare(&ctl, "ISS-90", &b.batch, None, Some(PEER)).await;
    assert!(waiting.ok, "{waiting:?}");
    let waiting_id = waiting.job_id.unwrap();
    // the plain way still waits for its dispatch, and refuses another declaration meanwhile
    let tree_a = b.repo.join(".claude/worktrees/iss-91");
    let cut_a = Cut {
        branch: "iss-91",
        from: Some("main"),
    };
    let plain = declare(&ctl, "ISS-91", &tree_a, Some(cut_a), Some(PEER)).await;
    assert!(
        !plain.ok
            && plain
                .reason
                .unwrap_or_default()
                .contains("no subagent has bound it")
    );

    let mut bound = Vec::new();
    for (n, key) in [(91, "ISS-91"), (92, "ISS-92")] {
        let tree = b.repo.join(format!(".claude/worktrees/iss-{n}"));
        let cut = Cut {
            branch: Box::leak(format!("iss-{n}").into_boxed_str()),
            from: Some("main"),
        };
        let reply = declare_for(
            &ctl,
            key,
            &tree,
            Some(cut),
            Some(PEER),
            (Some("web"), Some("builder-1")),
        )
        .await;
        assert!(reply.ok, "{key}: {reply:?}");
        let run_id = reply.job_id.unwrap();
        // the master wakes the builder with SendMessage: Claude Code fires SubagentStart for the
        // resume, and the box hears it on the run declared for it, never the one that waits
        bind_declared(
            &ctl,
            Some("builder-1"),
            Some("general-purpose"),
            MASTER,
            runner_core::agent_activity::now_ms(),
            None,
        );
        {
            let held = ctl.ledger.lock().unwrap();
            let led = held.as_ref().unwrap();
            let run = led.run_for_agent("builder-1").unwrap().unwrap();
            assert_eq!(
                run.run_id, run_id,
                "{key} is not bound to the resumed builder"
            );
            led.end_run(&run_id, "master", "done").unwrap();
        }
        bound.push(run_id);
    }
    let held = ctl.ledger.lock().unwrap();
    let led = held.as_ref().unwrap();
    assert_eq!(
        led.scope_builder(Some(PROJECT), "web")
            .unwrap()
            .unwrap()
            .issues,
        vec!["ISS-91", "ISS-92"]
    );
    assert_eq!(
        led.unbound_run_for_master(MASTER, "boot-1")
            .unwrap()
            .unwrap()
            .run_id,
        waiting_id,
        "a bound declaration took the run that waits for a dispatch"
    );
}

#[tokio::test]
async fn a_declaration_lost_between_its_preflight_and_its_open_gives_back_its_tree() {
    let b = Box_::new();
    let (client, _) = crate::test_core::fake_core(|path| match path {
        "/api/devices/me/run-sessions" => (
            409,
            r#"{"error":{"code":"ISSUE_LEASE_HELD","refusals":[{"code":"ISSUE_LEASE_HELD","path":"","detail":"issue lease held: ISS-89 is held by another box"}]},"details":{"holders":[{"issueKey":"ISS-89","deviceId":"d2","sessionId":"s9","runId":"r9","acquiredAt":"2026-12-31T00:00:00.000Z","boxRunId":"b9"}]}}"#,
        ),
        _ => (200, r#"{"ok":true}"#),
    })
    .await;
    let ctl = {
        let c = b.master_ctl();
        Arc::new(Control {
            tokens: crate::session_tokens::SessionTokens::at(b.dir.join("tokens2.json")),
            activity: c.activity.clone(),
            masters: c.masters.clone(),
            ledger: c.ledger.clone(),
            boot_id: c.boot_id.clone(),
            config_dir: c.config_dir.clone(),
            promises: std::sync::Mutex::new(GateMemory::default()),
            drain: c.drain.clone(),
            hosts: Arc::new(MasterIn(b.repo.clone())),
            core: Some(Arc::new(client)),
        })
    };
    let tree = b.repo.join(".claude/worktrees/iss-89");
    let cut = Cut {
        branch: "fix/iss-89",
        from: Some("main"),
    };
    let reply = declare(&ctl, "ISS-89", &tree, Some(cut), Some(PEER)).await;
    assert!(
        !reply.ok,
        "a declaration whose open was refused answered ok: {reply:?}"
    );
    let said = reply.reason.unwrap_or_default();
    assert!(said.contains("ISS-89 is held"), "{said}");
    assert!(said.contains("given back"), "{said}");
    assert!(!tree.exists(), "the tree the declare cut was left on disk");
    assert_eq!(
        git(&b.repo, &["branch", "--list", "fix/iss-89"]),
        "",
        "the branch the declare cut was left"
    );
    let held = ctl.ledger.lock().unwrap();
    let rows = held.as_ref().unwrap().runs_for_master(MASTER).unwrap();
    assert!(
        rows.iter().all(|r| r.ended_by.is_some()),
        "the run the declare wrote was left open"
    );
}

/// The control of `b`'s master, asking `client` as its core.
fn ctl_with_core(b: &Box_, client: runner_transport::CoreClient) -> Arc<Control> {
    let c = b.master_ctl();
    Arc::new(Control {
        tokens: crate::session_tokens::SessionTokens::at(b.dir.join("tokens2.json")),
        activity: c.activity.clone(),
        masters: c.masters.clone(),
        ledger: c.ledger.clone(),
        boot_id: c.boot_id.clone(),
        config_dir: c.config_dir.clone(),
        promises: std::sync::Mutex::new(GateMemory::default()),
        drain: c.drain.clone(),
        hosts: Arc::new(MasterIn(b.repo.clone())),
        core: Some(Arc::new(client)),
    })
}

const UNAGREED: &str = r#"{"error":{"code":"REQUIREMENT_REVISION_NOT_CURRENT","refusals":[{"code":"REQUIREMENT_REVISION_NOT_CURRENT","path":"","detail":"requirement REQ-9: its head is not set; a job is given only a current revision. Only a member holding project.write lifts this, by accepting a requirement revision: revision 2 is accepted at POST /api/projects/p/requirements/REQ-9/revisions/2/accept"}]}}"#;

/// FB-1931 (ISS-2284 c130): a builder over an issue whose requirement has no current revision is
/// refused at declare by the preflight, naming the requirement and who accepts its revision, and
/// no row is written.
#[tokio::test]
async fn a_builder_over_a_requirement_with_no_current_revision_is_refused_before_any_row() {
    let b = Box_::new();
    let (client, _) = crate::test_core::fake_core(|path| match path {
        "/api/devices/me/run-sessions/preflight" => (422, UNAGREED),
        _ => (200, r#"{"ok":true}"#),
    })
    .await;
    let ctl = ctl_with_core(&b, client);
    let tree = b.repo.join(".claude/worktrees/iss-762");
    let cut = Cut {
        branch: "fix/iss-762",
        from: Some("main"),
    };
    let reply = declare(&ctl, "ISS-762", &tree, Some(cut), Some(PEER)).await;
    assert!(
        !reply.ok,
        "a declare over a drifted requirement answered ok: {reply:?}"
    );
    let said = reply.reason.unwrap_or_default();
    assert!(
        said.contains("REQ-9") && said.contains("member holding"),
        "{said}"
    );
    assert_eq!(runs(&ctl), 0, "a refused declaration wrote a row");
    assert!(!tree.exists(), "a refused declaration cut a tree");
}

const UNDECLARED: &str = r#"{"error":{"code":"POLICY_UNDECLARED","refusals":[{"code":"POLICY_UNDECLARED","path":"","detail":"project p declares no policy"}]}}"#;

/// FB-1931: where the preflight admitted it (a core from before it asked, or a revision withdrawn
/// between the two), the open core refuses is the declare's answer: not ok, the row ended, the tree
/// given back. Sidchat's declare over ISS-762 succeeded with the refusal as a side line.
#[tokio::test]
async fn a_declare_never_succeeds_while_core_refuses_the_runs_session() {
    let unagreed: fn(&str) -> (u16, &'static str) = |path| match path {
        "/api/devices/me/run-sessions" => (422, UNAGREED),
        _ => (200, r#"{"ok":true}"#),
    };
    let undeclared: fn(&str) -> (u16, &'static str) = |path| match path {
        "/api/devices/me/run-sessions" => (422, UNDECLARED),
        _ => (200, r#"{"ok":true}"#),
    };
    for (code, answer) in [("REQ-9", unagreed), ("POLICY_UNDECLARED", undeclared)] {
        let b = Box_::new();
        let (client, _) = crate::test_core::fake_core(answer).await;
        let ctl = ctl_with_core(&b, client);
        let tree = b.repo.join(".claude/worktrees/iss-762");
        let cut = Cut {
            branch: "fix/iss-762",
            from: Some("main"),
        };
        let reply = declare(&ctl, "ISS-762", &tree, Some(cut), Some(PEER)).await;
        assert!(!reply.ok, "{code}: a refused open answered ok: {reply:?}");
        let said = reply.reason.unwrap_or_default();
        assert!(said.contains(code) && said.contains("given back"), "{said}");
        assert!(
            !tree.exists(),
            "{code}: the tree the declare cut was left on disk"
        );
        let held = ctl.ledger.lock().unwrap();
        let rows = held.as_ref().unwrap().runs_for_master(MASTER).unwrap();
        assert!(
            rows.iter().all(|r| r.ended_by.is_some()),
            "{code}: the run the declare wrote was left open"
        );
    }
}
