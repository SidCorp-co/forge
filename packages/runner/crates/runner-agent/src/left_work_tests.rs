//! Planted as agenfold's cleanup run 63a3944e left its box: a worktree it cut, a tested commit on
//! its branch that no remote holds, and the checkout's own tree untouched (ISS-2284 c129).

use super::*;
use crate::chat_checkout_test_repo::Repos;
use std::time::Duration;

fn before_the_turn() -> SystemTime {
    SystemTime::now() - Duration::from_secs(5)
}

#[tokio::test]
async fn a_commit_the_run_never_pushed_is_named_with_its_branch_and_tree() {
    let repos = Repos::new();
    let since = before_the_turn();
    let tree = repos.root.join("clone-cleanup");
    let tree_path = tree.to_str().unwrap();
    repos.git(
        &repos.clone,
        &[
            "worktree",
            "add",
            "-b",
            "cleanup/weekly-kr",
            tree_path,
            "dev",
        ],
    );
    std::fs::write(tree.join("report.ts"), "export const weekly = 1;\n").unwrap();
    repos.git(&tree, &["add", "report.ts"]);
    repos.git(&tree, &["commit", "-m", "weekly key-result report"]);
    let commit = repos.git(&tree, &["rev-parse", "HEAD"]);

    let left = read(&repos.clone, since).await;

    assert_eq!(left.unread, None);
    assert_eq!(
        left.trees,
        vec![LeftTree {
            worktree: repos.git(&tree, &["rev-parse", "--show-toplevel"]),
            branch: Some("cleanup/weekly-kr".into()),
            commit,
            commits_unpushed: Some(1),
            dirty: Some(false),
        }],
        "the checkout's own pushed tree is not named, the run's unpushed one is"
    );
}

#[tokio::test]
async fn a_pushed_branch_and_a_clean_new_tree_leave_nothing_to_name() {
    let repos = Repos::new();
    let since = before_the_turn();
    let tree = repos.root.join("clone-clean");
    repos.git(
        &repos.clone,
        &[
            "worktree",
            "add",
            "-b",
            "cleanup/nothing",
            tree.to_str().unwrap(),
            "dev",
        ],
    );
    std::fs::write(tree.join("landed.ts"), "export const landed = 1;\n").unwrap();
    repos.git(&tree, &["add", "landed.ts"]);
    repos.git(&tree, &["commit", "-m", "landed"]);
    repos.git(&tree, &["push", "origin", "cleanup/nothing"]);

    let left = read(&repos.clone, since).await;

    assert_eq!(
        left,
        LeftWork {
            trees: vec![],
            unread: None
        }
    );
}

#[tokio::test]
async fn a_tree_cut_in_the_turn_with_uncommitted_files_is_named_dirty() {
    let repos = Repos::new();
    let since = before_the_turn();
    let tree = repos.root.join("clone-dirty");
    repos.git(
        &repos.clone,
        &[
            "worktree",
            "add",
            "-b",
            "cleanup/half",
            tree.to_str().unwrap(),
            "dev",
        ],
    );
    std::fs::write(tree.join("half.ts"), "export const half = 1;\n").unwrap();

    let left = read(&repos.clone, since).await;

    assert_eq!(left.trees.len(), 1);
    assert_eq!(left.trees[0].branch.as_deref(), Some("cleanup/half"));
    assert_eq!(left.trees[0].commits_unpushed, Some(0));
    assert_eq!(left.trees[0].dirty, Some(true));
}

#[tokio::test]
async fn a_checkout_git_cannot_list_says_so_instead_of_nothing() {
    let dir = std::env::temp_dir().join(format!("forge-left-work-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();

    let left = read(&dir, before_the_turn()).await;

    let _ = std::fs::remove_dir_all(&dir);
    assert!(left.trees.is_empty());
    assert!(left.unread.unwrap().contains("could not be read"));
}

#[test]
fn the_report_is_the_shape_core_takes() {
    let left = LeftWork {
        trees: vec![LeftTree {
            worktree: "/w".into(),
            branch: None,
            commit: "72fd3574".into(),
            commits_unpushed: None,
            dirty: None,
        }],
        unread: None,
    };
    assert_eq!(
        serde_json::to_value(&left).unwrap(),
        serde_json::json!({
            "trees": [{ "worktree": "/w", "branch": null, "commit": "72fd3574", "commitsUnpushed": null, "dirty": null }],
            "unread": null
        })
    );
}

#[tokio::test]
async fn a_fire_session_is_read_once_its_process_ends_not_when_its_stream_stops() {
    let (tx, rx) = mpsc::channel::<RunnerEvent>(4);
    let (relayed, watched) = watch(rx, true);
    let mut ended = watched.expect("a fire session is watched").ended;
    drop(relayed);
    tx.send(RunnerEvent::Done).await.unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(
        ended.try_recv().is_err(),
        "the process still runs after its stream stopped"
    );
    drop(tx);
    tokio::time::timeout(Duration::from_secs(5), ended)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn a_session_no_fire_started_is_not_watched() {
    let (_tx, rx) = mpsc::channel::<RunnerEvent>(4);
    assert!(watch(rx, false).1.is_none());
}
