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

/// A fake core answering the left-work report `status`, recording each path and body it took.
async fn left_work_core(
    status: u16,
) -> (
    CoreClient,
    std::sync::Arc<std::sync::Mutex<Vec<(String, String)>>>,
) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let log = seen.clone();
    tokio::spawn(async move {
        while let Ok((mut sock, _)) = listener.accept().await {
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let n = sock.read(&mut chunk).await.unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&buf).to_string();
                if let Some(at) = text.find("\r\n\r\n") {
                    let length = text[..at]
                        .lines()
                        .find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            k.eq_ignore_ascii_case("content-length")
                                .then(|| v.trim().parse::<usize>().ok())?
                        })
                        .unwrap_or(0);
                    if buf.len() >= at + 4 + length {
                        let path = text.split_whitespace().nth(1).unwrap_or("").to_string();
                        log.lock().unwrap().push((path, text[at + 4..].to_string()));
                        break;
                    }
                }
            }
            let head = format!(
                "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{{}}"
            );
            let _ = sock.write_all(head.as_bytes()).await;
            let _ = sock.shutdown().await;
        }
    });
    (CoreClient::new(format!("http://{addr}"), "token"), seen)
}

/// ISS-2284 c129 and c70, planted as agenfold's run 63a3944e ended: the runner service restarted
/// under a fire's session that had committed and not pushed. The report it owed is kept from the
/// turn's start, and the next start sends it naming the commit; one core refuses stays owed, and
/// one owed past two days is dropped unsent.
#[tokio::test]
async fn a_report_owed_when_the_service_restarted_is_sent_by_the_next_start() {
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
    let dir = repos.root.join("left-work-owed");
    let owed = Owed {
        session_id: "63a3944e".into(),
        checkout: repos.clone.to_str().unwrap().into(),
        since: secs(since),
    };
    keep(&dir, &owed).unwrap();

    let (down, _) = left_work_core(503).await;
    report_owed_in(&down, &dir, SystemTime::now()).await;
    assert_eq!(
        owed_in(&dir),
        vec![owed.clone()],
        "a report core did not take was dropped"
    );

    let (core, seen) = left_work_core(200).await;
    report_owed_in(&core, &dir, SystemTime::now()).await;
    let seen = seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 1, "{seen:?}");
    assert_eq!(seen[0].0, "/api/schedules/sessions/63a3944e/left-work");
    assert!(
        seen[0].1.contains(&commit) && seen[0].1.contains("cleanup/weekly-kr"),
        "{}",
        seen[0].1
    );
    assert!(owed_in(&dir).is_empty(), "a sent report stayed owed");

    keep(&dir, &owed).unwrap();
    let (late, late_seen) = left_work_core(200).await;
    report_owed_in(&late, &dir, SystemTime::now() + OWED_FOR * 2).await;
    assert!(
        late_seen.lock().unwrap().is_empty(),
        "a report owed past two days was sent"
    );
    assert!(owed_in(&dir).is_empty());
}
