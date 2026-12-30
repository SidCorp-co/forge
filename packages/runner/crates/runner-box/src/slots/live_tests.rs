//! ISS-2284 c123: a live android box whose emulator dies is failed by name within one sweep.

use super::tests::{boxes, Said};
use super::warm_tests::{failed_of, fake_adb, plant_android};
use super::*;
use crate::testkit::{box_id, Scratch};

fn go_live(b: &Boxes, id: &str) -> Arc<Running> {
    let mut slots = b.slots();
    let slot = slots.get_mut(id).unwrap();
    slot.warm = false;
    slot.running.clone().unwrap()
}

#[tokio::test]
async fn a_live_android_box_whose_emulator_was_killed_is_failed_naming_the_kill_at_the_next_sweep()
{
    let id = box_id();
    let root = Scratch::new("live");
    let said = Arc::new(Said::default());
    let b = boxes(&root, said.clone());
    let adb = fake_adb(&root);
    plant_android(&b, &root, id, 5554, &adb);
    let Running::Android(a) = &*go_live(&b, id) else {
        panic!("planted android")
    };
    let emulator = tokio::process::Command::new("sleep")
        .arg("600")
        .spawn()
        .unwrap();
    let pid = emulator.id().unwrap().to_string();
    a.adopt_emulator(emulator);

    b.sweep_devices().await;
    assert!(failed_of(&said, id).is_none(), "{:?}", said.kinds());

    let killed = std::process::Command::new("kill")
        .args(["-9", &pid])
        .status()
        .unwrap();
    assert!(killed.success());
    tokio::time::sleep(Duration::from_millis(200)).await;
    b.sweep_devices().await;
    let failed = failed_of(&said, id).expect("failed by name");
    assert_eq!(failed["failure"], "BOX_DEVICE_GONE");
    let detail = failed["detail"].as_str().unwrap();
    assert!(
        detail.contains("emulator on emulator-5554 exited") && detail.contains("SIGKILL"),
        "names the exit: {detail}"
    );
    assert!(detail.contains("OOM killer"), "{detail}");
    assert!(!b.slots().contains_key(id), "reaped");
}

#[tokio::test]
async fn a_live_box_whose_adb_stops_answering_is_failed_at_its_third_missed_sweep_and_a_live_one_never(
) {
    let dead = box_id();
    let live = box_id();
    let root = Scratch::new("live");
    let said = Arc::new(Said::default());
    let b = boxes(&root, said.clone());
    let adb = fake_adb(&root);
    plant_android(&b, &root, dead, 5556, &adb);
    plant_android(&b, &root, live, 5554, &adb);
    go_live(&b, dead);
    go_live(&b, live);

    for _ in 1..LIVE_MISSES {
        b.sweep_devices().await;
    }
    assert!(failed_of(&said, dead).is_none(), "{:?}", said.kinds());
    b.sweep_devices().await;
    let failed = failed_of(&said, dead).expect("failed by name");
    assert!(failed["detail"].as_str().unwrap().contains("get-state"));
    assert!(failed_of(&said, live).is_none(), "{:?}", said.kinds());
    assert!(b.slots().contains_key(live));
}

#[tokio::test]
async fn an_android_box_answers_its_own_phone_verbs_on_the_runner_and_never_hands_them_to_agent_device(
) {
    let id = box_id();
    let root = Scratch::new("own");
    let said = Arc::new(Said::default());
    let b = boxes(&root, said.clone());
    let adb = fake_adb(&root);
    plant_android(&b, &root, id, 5554, &adb);
    go_live(&b, id);
    let act = json!({ "boxId": id, "actId": "1c9e7a52-3c4d-4e6f-8a1b-2c3d4e5f6a7c", "command": ["phone", "bogus"], "kind": "read" });
    b.handle("box.act", act).await.unwrap();
    let k = said.kinds();
    let report = k.iter().find(|k| k["kind"] == "act").expect("act report");
    assert_eq!(report["exitCode"], 2);
    let stderr = report["stderr"].as_str().unwrap();
    assert!(stderr.contains("`phone shot --keyboard`"), "{stderr}");
}
