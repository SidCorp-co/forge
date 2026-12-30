//! A resident's ended sessions leave Claude Code's background list (ISS-2382), proven against the
//! fake `claude` whose `rm` takes the entry off the list and keeps its conversation.

use super::*;
use crate::bg_session::fake_claude::FakeClaude;

/// One entry as `claude agents --json --all` prints it: `pid` present while a process runs it.
fn entry(id: &str, sid: &str, name: &str, live: bool) -> String {
    let pid = if live { r#""pid":999999999,"# } else { "" };
    let state = if live { "working" } else { "blocked" };
    format!(
        r#"{{{pid}"id":"{id}","kind":"background","sessionId":"{sid}","name":"{name}","state":"{state}","startedAt":5}}"#
    )
}

fn launch_of(name: &str, fake: &FakeClaude) -> BgLaunch {
    BgLaunch {
        name: name.to_string(),
        cwd: fake.dir.clone(),
        settings: fake.dir.join(format!("{name}.settings.json")),
        permission_mode: "bypassPermissions".into(),
        prompt: Some("your brief".into()),
        ..BgLaunch::default()
    }
}

/// Criterion 1: the session `kill` stopped is removed once it reads gone, and its conversation
/// is kept.
#[tokio::test]
async fn a_killed_residents_stopped_entry_is_removed_and_its_conversation_kept() {
    let name = "forge-master-kill-rm";
    let fake = FakeClaude::listing("kill-rm", &[entry("k1", "kill-rm-s1", name, true)]);
    fake.on_stop_entry(&entry("k1", "kill-rm-s1", name, false));
    kill(name).await.unwrap();
    assert_eq!(fake.calls("stops").trim(), "k1");
    assert_eq!(
        fake.listed_ids(),
        Vec::<String>::new(),
        "the stopped session is still on the background list"
    );
    assert_eq!(fake.calls("rms").trim(), "k1");
    assert!(fake.keeps_conversation("kill-rm-s1"));
}

/// Criterion 1: a removal Claude Code refuses is said by name, and neither the kill nor a later
/// placement sweep asks again.
#[tokio::test]
async fn a_refused_removal_is_said_once_and_not_retried_by_the_next_sweep() {
    let name = "forge-master-kill-refused";
    let fake = FakeClaude::listing(
        "kill-refused",
        &[entry("k2", "kill-refused-s2", name, true)],
    );
    fake.on_stop_entry(&entry("k2", "kill-refused-s2", name, false));
    fake.refuse_rm(
        "k2",
        "k2 has unpushed commits; pass --discard-unpushed abc123@wt-9",
    );
    kill(name)
        .await
        .expect("the session is gone, which is what kill answers for");
    assert_eq!(fake.listed_ids(), ["k2"]);
    let left = sweep(name, None).await.unwrap();
    assert_eq!(left.len(), 1, "the refused entry is still listed: {left:?}");
    assert_eq!(
        fake.calls("rms").lines().count(),
        1,
        "the refusal was asked again"
    );
}

/// Criterion 2: placing a resident with three ended entries of its name leaves one entry of that
/// name, the one it started; another name's entries are not its to take.
#[tokio::test]
async fn placing_a_resident_over_three_stale_entries_leaves_one_entry_of_its_name() {
    let name = "forge-master-converge";
    let other = entry("o1", "converge-other", "forge-master-someone-else", false);
    let fake = FakeClaude::listing(
        "converge",
        &[
            entry("c1", "converge-s1", name, false),
            entry("c2", "converge-s2", name, false),
            entry("c3", "converge-s3", name, false),
            other,
        ],
    );
    let placed = begin(launch_of(name, &fake), None, "your brief")
        .await
        .unwrap();
    let Placed::Started(s) = placed else {
        panic!("a resident with nothing to resume was not started: {placed:?}")
    };
    let mut want = vec!["o1".to_string(), s.id.clone()];
    want.sort();
    assert_eq!(fake.listed_ids(), want);
    let rms = fake.calls("rms");
    let mut rms: Vec<&str> = rms.lines().collect();
    rms.sort_unstable();
    assert_eq!(rms, ["c1", "c2", "c3"]);
}

/// Criterion 2: the ended entry holding the conversation a placement resumes is kept and woken,
/// the rest of its name removed.
#[tokio::test]
async fn the_sweep_keeps_the_entry_of_the_conversation_being_resumed() {
    let name = "forge-master-keep";
    let fake = FakeClaude::listing(
        "keep",
        &[
            entry("e1", "keep-s1", name, false),
            entry("e2", "keep-s2", name, false),
            entry("e3", "keep-s3", name, false),
        ],
    );
    let left = sweep(name, Some("keep-s2")).await.unwrap();
    assert_eq!(fake.listed_ids(), ["e2"]);
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].session_id, "keep-s2");
}

/// Criterion 3: a successor resuming its predecessor's conversation by session id still resumes
/// once the predecessor's entry was removed, continuing that same conversation.
#[tokio::test]
async fn a_successor_resumes_its_predecessors_conversation_after_the_entry_is_removed() {
    let name = "forge-master-successor";
    let fake = FakeClaude::listing("successor", &[entry("p1", "successor-conv", name, true)]);
    fake.on_stop_entry(&entry("p1", "successor-conv", name, false));
    kill(name).await.unwrap();
    assert!(
        fake.listed_ids().is_empty(),
        "the predecessor's entry was not removed"
    );

    let mut launch = launch_of(name, &fake);
    launch.resume = Some("successor-conv".into());
    let placed = begin(launch, Some("successor-conv"), "your brief")
        .await
        .unwrap();
    let Placed::Started(s) = placed else {
        panic!("the successor was not started: {placed:?}")
    };
    assert_eq!(s.session_id, "successor-conv");
    assert!(
        fake.calls("launches").contains("--resume successor-conv"),
        "{}",
        fake.calls("launches")
    );
    assert_eq!(fake.listed_ids(), [s.id]);
}
