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

const GBOARD: &str = "com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME";
const HELPER: &str = "com.callstack.agentdevice.imehelper/.TestInputMethodService";

/// An emulator's adb for the phone verbs, and an agent-device that puts its helper keyboard back.
fn phone_tools(root: &Scratch) -> PathBuf {
    let s = root.path().join("phone");
    std::fs::create_dir_all(&s).unwrap();
    std::fs::write(s.join("ime"), HELPER).unwrap();
    let adb = format!(
        r#"S={s}
shift 2
case "$*" in
  "shell ime list -a -s") printf '%s\n' "{HELPER}" "{GBOARD}";;
  "shell ime set "*) echo "$4" > $S/ime;;
  "shell settings get secure default_input_method") cat $S/ime;;
  "shell wm size") echo "Physical size: 1080x2400";;
  "shell wm density") echo "Physical density: 420";;
  "shell dumpsys input_method") echo "mInputShown=true";;
  "shell dumpsys activity activities") echo "topResumedActivity=ActivityRecord{{1 u0 com.orvio.owner/.Main t7}}";;
  "pull "*) printf '\211PNG' > "$3";;
esac
exit 0"#,
        s = s.display()
    );
    root.script(
        "bin/agent-device",
        &format!("echo {HELPER} > {}/ime; echo 'Filled 5 chars'", s.display()),
    );
    root.script("bin/adb", &adb)
}

async fn act_on(b: &Boxes, said: &Said, id: &str, n: u8, command: &[&str]) -> Value {
    let act_id = format!("1c9e7a52-3c4d-4e6f-8a1b-2c3d4e5f6a{n:02x}");
    let frame = json!({ "boxId": id, "actId": act_id, "command": command, "kind": "write" });
    b.handle("box.act", frame).await.unwrap();
    said.kinds()
        .into_iter()
        .find(|k| k["kind"] == "act" && k["actId"] == act_id.as_str())
        .expect("act report")
}

// ISS-2426 c4 c5: the keyboard-open shot goes to core as the act's shot, as an ios screenshot does
// ISS-2426 c1: a driver act that put agent-device's helper back is answered with the chosen keyboard set again
#[tokio::test]
async fn an_android_phone_shot_is_sent_as_its_acts_shot_and_a_driver_act_keeps_the_chosen_keyboard()
{
    let id = box_id();
    let root = Scratch::new("shot");
    let said = Arc::new(Said::default());
    let b = boxes(&root, said.clone());
    let adb = phone_tools(&root);
    plant_android(&b, &root, id, 5554, &adb);
    go_live(&b, id);

    assert_eq!(
        act_on(&b, &said, id, 1, &["set", "keyboard", "gboard"]).await["exitCode"],
        0
    );
    let shot = act_on(&b, &said, id, 2, &["phone", "shot", "--keyboard"]).await;
    assert_eq!(shot["exitCode"], 0, "{shot}");
    let sent = said.2.lock().unwrap().clone();
    assert_eq!(sent.len(), 1, "one shot sent");
    assert_eq!(
        (sent[0].0.as_str(), sent[0].1.as_str()),
        (id, shot["actId"].as_str().unwrap())
    );
    assert_eq!(sent[0].2, b"\x89PNG");

    let filled = act_on(&b, &said, id, 3, &["fill", "@e3", "hello"]).await;
    assert_eq!(filled["exitCode"], 0, "{filled}");
    let stderr = filled["stderr"].as_str().unwrap();
    assert!(
        stderr.contains("agent-device put its automation helper back") && stderr.contains(GBOARD),
        "{stderr}"
    );
    let ime = std::fs::read_to_string(root.path().join("phone/ime")).unwrap();
    assert_eq!(ime.trim(), GBOARD);
}
