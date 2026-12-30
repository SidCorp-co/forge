//! ISS-1324: a warm box is handed out only while its device answers. A warm android box whose
//! emulator is not running is failed `BOX_DEVICE_GONE` by name, with adb's answer, and reaped,
//! never handed out; the health sweep finds it before an open does. adb is a script.

use super::tests::{boxes, plant_browser, Said};
use super::*;
use crate::android::{Android, Tools};
use crate::testkit::{box_id, Scratch};
use std::path::Path;

/// adb as a script: emulator-5556 is gone, emulator-5554 is booted and answers.
pub(super) fn fake_adb(root: &Scratch) -> PathBuf {
    root.script(
        "bin/adb",
        r#"case "$2" in
  emulator-5556) echo "error: device 'emulator-5556' not found" >&2; exit 1;;
esac
case "$3" in
  get-state) echo device;;
  shell) echo 1;;
esac
exit 0"#,
    )
}

/// A warm android box on `port`, planted as the runner holds one after its open.
pub(super) fn plant_android(b: &Boxes, root: &Scratch, id: &str, port: u16, adb: &Path) {
    let tools = Tools {
        emulator: root.path().join("bin/emulator"),
        adb: adb.to_path_buf(),
        agent_device: root.path().join("bin/agent-device"),
        sdk: root.path().join("sdk"),
        scrcpy_server: root.path().join("scrcpy-server"),
        scrcpy_version: "3.3.3".into(),
        node_dir: None,
        avd_home: None,
    };
    let dir = b.0.ctx.box_dir(id);
    let a = Android::new(
        id,
        tools,
        port,
        dir.join("session.webm"),
        dir.join("device"),
    );
    b.slots().insert(
        id.into(),
        Slot {
            running: Some(Arc::new(Running::Android(a))),
            held: watch::channel(false).0,
            clock: record::Clock::started_now(),
            recording: false,
            recorder: Default::default(),
            warm: true,
            closing: false,
            misses: 0,
            attach: None,
        },
    );
}

pub(super) fn failed_of(said: &Said, id: &str) -> Option<Value> {
    said.0
        .lock()
        .unwrap()
        .iter()
        .find(|(b, k)| b == id && k["state"] == "failed")
        .map(|(_, k)| k.clone())
}

#[tokio::test]
async fn a_warm_android_box_whose_emulator_is_gone_is_failed_by_name_never_handed_out() {
    let dead = box_id();
    let root = Scratch::new("warm");
    let said = Arc::new(Said::default());
    let b = boxes(&root, said.clone());
    let adb = fake_adb(&root);
    plant_android(&b, &root, dead, 5556, &adb);

    b.handle(
        "box.assign",
        json!({ "boxId": dead, "url": null, "asPerson": false }),
    )
    .await
    .unwrap();
    assert!(
        said.kinds().iter().all(|k| k["state"] != "ready"),
        "never handed out: {:?}",
        said.kinds()
    );
    let failed = failed_of(&said, dead).expect("failed by name");
    assert_eq!(failed["failure"], "BOX_DEVICE_GONE");
    let detail = failed["detail"].as_str().unwrap();
    assert!(
        detail.contains("get-state") && detail.contains("not found"),
        "names the check and adb's answer: {detail}"
    );
    assert!(detail.contains("emulator log tail"), "{detail}");
    assert!(
        !b.slots().contains_key(dead),
        "reaped: the runner holds it no more"
    );
}

#[tokio::test]
async fn the_sweep_fails_the_dead_warm_box_and_hands_out_the_live_one() {
    let dead = box_id();
    let live = box_id();
    let root = Scratch::new("warm");
    let said = Arc::new(Said::default());
    let b = boxes(&root, said.clone());
    let adb = fake_adb(&root);
    plant_android(&b, &root, dead, 5556, &adb);
    plant_android(&b, &root, live, 5554, &adb);

    b.sweep_devices().await;
    assert_eq!(
        failed_of(&said, dead).map(|k| k["failure"].clone()),
        Some(json!("BOX_DEVICE_GONE"))
    );
    assert!(failed_of(&said, live).is_none(), "{:?}", said.kinds());
    assert!(!b.slots().contains_key(dead) && b.slots().contains_key(live));

    b.handle(
        "box.assign",
        json!({ "boxId": live, "url": null, "asPerson": false }),
    )
    .await
    .unwrap();
    let ready = said
        .0
        .lock()
        .unwrap()
        .iter()
        .find(|(id, k)| id == live && k["state"] == "ready")
        .map(|(_, k)| k.clone());
    assert!(
        ready.is_some(),
        "the live one is handed out: {:?}",
        said.kinds()
    );
    assert!(
        !b.slots()[live].warm,
        "handed out, the sweep leaves it to its holder"
    );
}

/// ISS-1692: a warm browser box whose daemon pid names no running process is not live, however
/// its files look. The sweep fails it `BOX_DEVICE_GONE` by name and reaps it, so it is never
/// handed out. The move of box state out of /tmp must not hide that loss.
#[cfg(unix)]
#[tokio::test]
async fn a_warm_browser_box_whose_daemon_pid_names_no_process_is_failed_device_gone() {
    let dead = box_id();
    let root = Scratch::new("warm");
    let said = Arc::new(Said::default());
    let b = boxes(&root, said.clone());
    let dir = plant_browser(&b, &root, dead, 41003);
    // the daemon is gone: its pid names a process that does not exist
    std::fs::write(dir.join("b.pid"), "2147483646").unwrap();
    b.slots().get_mut(dead).unwrap().warm = true;

    b.sweep_devices().await;
    let failed = failed_of(&said, dead).expect("failed by name");
    assert_eq!(failed["failure"], "BOX_DEVICE_GONE");
    let detail = failed["detail"].as_str().unwrap();
    assert!(
        detail.contains("no longer running"),
        "names the check: {detail}"
    );
    assert!(!b.slots().contains_key(dead), "reaped");
}
