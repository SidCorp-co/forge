use super::*;
use crate::android::Tools;
use crate::testkit::{box_id, Scratch};

const GBOARD: &str = "com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME";
const HELPER: &str = "com.callstack.agentdevice.imehelper/.TestInputMethodService";

fn fake_adb(root: &Scratch) -> PathBuf {
    let s = root.path().join("state");
    std::fs::create_dir_all(&s).unwrap();
    std::fs::write(s.join("ime"), HELPER).unwrap();
    std::fs::write(s.join("shown"), "true").unwrap();
    std::fs::write(
        s.join("pkgs"),
        "package:com.callstack.agentdevice.imehelper\n",
    )
    .unwrap();
    std::fs::write(s.join("front"), "com.android.launcher3/.Launcher").unwrap();
    let body = r#"S=__S__
shift 2
echo "$*" >> $S/calls
if [ -s $S/drop ] && case "$*" in *"$(cat $S/drop)"*) true;; *) false;; esac; then : > $S/drop; exit 255; fi
case "$*" in
  "wait-for-device") ;;
  "shell ime list -a -s") printf '%s\n' "__H__" "__G__";;
  "shell ime enable "*) ;;
  "shell ime set "*) echo "$4" > $S/ime;;
  "shell settings get secure default_input_method") cat $S/ime;;
  "shell settings put "*) ;;
  "shell wm size") echo "Physical size: 1080x2400"; [ -s $S/size ] && echo "Override size: $(cat $S/size)";;
  "shell wm size reset") : > $S/size;;
  "shell wm size "*) echo "$4" > $S/size;;
  "shell wm density") echo "Physical density: 420"; [ -s $S/density ] && echo "Override density: $(cat $S/density)";;
  "shell wm density reset") : > $S/density;;
  "shell wm density "*) echo "$4" > $S/density;;
  "shell dumpsys input_method") echo "  mInputShown=$(cat $S/shown) mShowRequested=true";;
  "shell dumpsys activity activities") echo "  topResumedActivity=ActivityRecord{1a2b u0 $(cat $S/front) t7}";;
  "shell pm list packages -3") cat $S/pkgs;;
  "install -r "*broken.apk) echo "Failure [INSTALL_FAILED_NO_MATCHING_ABIS]" >&2; exit 1;;
  "install -r "*) echo "package:com.orvio.owner" >> $S/pkgs; echo Success;;
  "shell monkey -p "*) echo "$4/.MainActivity" > $S/front;;
  "shell dumpsys package com.orvio.owner") echo "    versionCode=42 minSdk=24 targetSdk=35"; echo "    versionName=1.4.2";;
  "shell screencap -p "*) ;;
  "shell am start "*) ;;
  "pull "*) printf 'PNG' > "$3";;
  *) echo "fake adb: $*" >&2; exit 9;;
esac
exit 0"#
    .replace("__S__", &s.to_string_lossy())
    .replace("__H__", HELPER)
    .replace("__G__", GBOARD);
    root.script("bin/adb", &body)
}

fn phone_of(root: &Scratch) -> Android {
    let adb = fake_adb(root);
    let tools = Tools {
        emulator: root.path().join("bin/emulator"),
        adb,
        agent_device: root.path().join("bin/agent-device"),
        sdk: root.path().join("sdk"),
        scrcpy_server: root.path().join("scrcpy-server"),
        scrcpy_version: "3.3.3".into(),
        node_dir: None,
        avd_home: None,
    };
    let dir = root.path().join("box");
    Android::new(
        box_id(),
        tools,
        5554,
        dir.join("session.webm"),
        dir.join("device"),
    )
}

fn set(root: &Scratch, file: &str, v: &str) {
    std::fs::write(root.path().join("state").join(file), v).unwrap();
}

fn calls(root: &Scratch) -> String {
    std::fs::read_to_string(root.path().join("state/calls")).unwrap_or_default()
}

async fn run(a: &Android, words: &str) -> Outcome {
    let command: Vec<String> = words.split(' ').map(str::to_string).collect();
    match act(a, &command).await {
        Some(o) => o,
        None => shot_act(a, &command).await.expect("a box-own act").0,
    }
}

fn args(v: &[String]) -> String {
    v.join(" ")
}

#[tokio::test]
async fn c103_set_keyboard_moves_off_the_automation_helper_to_a_real_keyboard_and_agent_device_opens_no_helper_again(
) {
    let root = Scratch::new("kbd");
    let a = phone_of(&root);
    let open = vec!["open".to_string(), "com.orvio.owner".into()];
    assert_eq!(args(&driver_args(&a, &open)), "open com.orvio.owner");

    let o = run(&a, "set keyboard gboard").await;
    assert_eq!(o.exit_code, 0, "{}", o.stderr);
    let said: Value = serde_json::from_str(&o.stdout).unwrap();
    assert_eq!(said["keyboard"], json!({ "ime": GBOARD, "real": true }));
    let log = calls(&root);
    assert!(log.contains(&format!("shell ime set {GBOARD}")), "{log}");
    assert!(log.contains("show_ime_with_hard_keyboard 1"), "{log}");
    assert_eq!(
        args(&driver_args(&a, &open)),
        "open com.orvio.owner --no-test-ime"
    );
    let typed = vec!["type".to_string(), "hello".into()];
    assert_eq!(args(&driver_args(&a, &typed)), "type hello");

    let back = run(&a, "set keyboard helper").await;
    assert_eq!(back.exit_code, 0, "{}", back.stderr);
    assert_eq!(args(&driver_args(&a, &open)), "open com.orvio.owner");
}

#[tokio::test]
async fn c103_an_unknown_keyboard_is_refused_naming_what_the_emulator_holds_and_changes_nothing() {
    let root = Scratch::new("kbd");
    let a = phone_of(&root);
    let o = run(&a, "set keyboard swiftkey").await;
    assert_ne!(o.exit_code, 0);
    assert!(
        o.stderr.contains("no keyboard `swiftkey` is installed"),
        "{}",
        o.stderr
    );
    assert!(
        o.stderr.contains(GBOARD) && o.stderr.contains(HELPER),
        "{}",
        o.stderr
    );
    assert!(!calls(&root).contains("ime set"), "nothing set");
    assert!(!a.real_keyboard());
}

#[test]
fn c104_a_viewport_in_dp_is_sized_at_the_screen_density_and_one_too_big_is_refused() {
    assert_eq!(fit((360, 720), (1080, 2400), 420), Ok((945, 1890, 420)));
    assert_eq!(fit((411, 914), (1080, 2400), 420), Ok((1079, 2400, 420)));
    assert_eq!(fit((800, 1280), (1080, 2400), 420), Ok((1080, 1728, 216)));
    let big = fit((2000, 4000), (1080, 2400), 420).unwrap_err();
    assert!(
        big.contains("does not fit this emulator's 1080x2400 px screen"),
        "{big}"
    );
    assert!(fit((200, 720), (1080, 2400), 420)
        .unwrap_err()
        .contains("under the 240 dp"));
}

#[tokio::test]
async fn c104_set_viewport_360_720_shows_the_app_at_360x720_dp_and_answers_the_effective_size() {
    let root = Scratch::new("vp");
    let a = phone_of(&root);
    let o = run(&a, "set viewport 360 720").await;
    assert_eq!(o.exit_code, 0, "{}", o.stderr);
    let said: Value = serde_json::from_str(&o.stdout).unwrap();
    assert_eq!(
        said["viewport"],
        json!({ "width": 360, "height": 720, "px": { "width": 945, "height": 1890 }, "density": 420 })
    );
    assert!(calls(&root).contains("shell wm size 945x1890"));
    assert_eq!(a.size(), (945, 1890), "the viewer is offered the new size");
    let read: Value = serde_json::from_str(&run(&a, "phone").await.stdout).unwrap();
    assert_eq!(
        (
            read["viewport"]["width"].clone(),
            read["viewport"]["height"].clone()
        ),
        (json!(360), json!(720))
    );

    let reset: Value = serde_json::from_str(&run(&a, "set viewport reset").await.stdout).unwrap();
    assert_eq!(
        (
            reset["viewport"]["width"].clone(),
            reset["viewport"]["height"].clone()
        ),
        (json!(411), json!(914))
    );
    let bad = run(&a, "set viewport wide 720").await;
    assert!(
        bad.exit_code != 0 && bad.stderr.contains("takes a width and height in dp"),
        "{}",
        bad.stderr
    );
}

#[tokio::test]
async fn c105_c108_an_apk_installs_opens_at_the_front_its_deep_link_follows_and_the_judge_reads_its_build(
) {
    let root = Scratch::new("app");
    let a = phone_of(&root);
    let until = tokio::time::Instant::now() + Duration::from_secs(10);
    a.ready(
        Some((360, 720)),
        Some("/builds/orvio-owner.apk"),
        Some("orvio://scan"),
        until,
    )
    .await
    .unwrap();
    let log = calls(&root);
    let at = |s: &str| log.find(s).unwrap_or_else(|| panic!("{s} in {log}"));
    assert!(at("wm size 945x1890") < at("install -r /builds/orvio-owner.apk"));
    assert!(
        at("monkey -p com.orvio.owner")
            < at("am start -a android.intent.action.VIEW -d orvio://scan")
    );
    let read: Value = serde_json::from_str(&run(&a, "phone").await.stdout).unwrap();
    assert_eq!(
        read["app"],
        json!({ "package": "com.orvio.owner", "versionName": "1.4.2", "versionCode": "42" })
    );
    assert_eq!(read["foreground"], "com.orvio.owner/.MainActivity");
}

#[tokio::test]
async fn c105_an_aab_and_a_build_that_will_not_install_are_each_refused_by_name() {
    let root = Scratch::new("app");
    let a = phone_of(&root);
    let aab = a
        .install("https://expo.dev/artifacts/eas/owner.aab", SHORT)
        .await
        .unwrap_err();
    assert!(
        aab.contains("is an .aab") && aab.contains("universal .apk"),
        "{aab}"
    );
    let broken = a.install("/builds/broken.apk", SHORT).await.unwrap_err();
    assert!(
        broken.contains("did not install") && broken.contains("INSTALL_FAILED_NO_MATCHING_ABIS"),
        "{broken}"
    );
    let zip = a.install("/builds/owner.zip", SHORT).await.unwrap_err();
    assert!(zip.contains("installs an .apk"), "{zip}");
}

#[tokio::test]
async fn c106_a_keyboard_shot_with_a_real_keyboard_shown_answers_the_shot_viewport_keyboard_and_build(
) {
    let root = Scratch::new("shot");
    let a = phone_of(&root);
    a.ready(
        Some((360, 720)),
        Some("/builds/orvio-owner.apk"),
        None,
        tokio::time::Instant::now() + SHORT,
    )
    .await
    .unwrap();
    assert_eq!(run(&a, "set keyboard gboard").await.exit_code, 0);
    let o = run(&a, "phone shot --keyboard").await;
    assert_eq!(o.exit_code, 0, "{}", o.stderr);
    let said: Value = serde_json::from_str(&o.stdout).unwrap();
    assert_eq!(
        said["keyboard"],
        json!({ "ime": GBOARD, "real": true, "shown": true })
    );
    assert_eq!(said["viewport"]["width"], 360);
    assert_eq!(said["app"]["package"], "com.orvio.owner");
    let shot = said["shot"].as_str().unwrap();
    assert_eq!(
        std::fs::read(shot).unwrap(),
        b"PNG",
        "the shot is on the device: {shot}"
    );
    let next: Value = serde_json::from_str(&run(&a, "phone shot").await.stdout).unwrap();
    assert_ne!(next["shot"], said["shot"], "each shot is a file of its own");
}

#[tokio::test]
async fn c107_a_hidden_keyboard_or_the_helper_fails_the_keyboard_shot_by_name_so_it_cannot_pass() {
    let root = Scratch::new("shot");
    let a = phone_of(&root);
    let helper = run(&a, "phone shot --keyboard").await;
    assert_ne!(helper.exit_code, 0);
    assert!(
        helper.stderr.contains("automation helper"),
        "{}",
        helper.stderr
    );

    assert_eq!(run(&a, "set keyboard gboard").await.exit_code, 0);
    set(&root, "shown", "false");
    let hidden = run(&a, "phone shot --keyboard").await;
    assert_ne!(hidden.exit_code, 0);
    assert!(
        hidden.stderr.contains("keyboard was not shown"),
        "{}",
        hidden.stderr
    );
    let said: Value = serde_json::from_str(&hidden.stdout).unwrap();
    assert_eq!(
        said["keyboard"]["shown"], false,
        "the shot still says what it shows"
    );
    assert_eq!(input_shown("mFoo=1"), None);
}

#[tokio::test]
async fn a_driver_verb_is_no_box_own_act() {
    let root = Scratch::new("own");
    let a = phone_of(&root);
    assert!(act(&a, &["snapshot".to_string()]).await.is_none());
    assert!(act(&a, &["keyboard".to_string(), "status".into()])
        .await
        .is_none());
}

// ISS-2426 c2 c4: the emulator drops its adb transport after `wm size`; a read run then comes back
#[tokio::test]
async fn iss2426_c2_c4_a_read_and_a_shot_answer_across_the_adb_transport_dropping_once() {
    let root = Scratch::new("drop");
    let a = phone_of(&root);
    assert_eq!(run(&a, "set viewport 360 720").await.exit_code, 0);
    set(&root, "drop", "dumpsys input_method");
    let o = run(&a, "phone").await;
    assert_eq!(o.exit_code, 0, "{}", o.stderr);
    let said: Value = serde_json::from_str(&o.stdout).unwrap();
    assert_eq!(said["viewport"]["width"], 360);
    assert!(calls(&root).contains("wait-for-device"), "{}", calls(&root));

    set(&root, "drop", "pull ");
    let shot = run(&a, "phone shot").await;
    assert_eq!(shot.exit_code, 0, "{}", shot.stderr);

    let waits = calls(&root).matches("wait-for-device").count();
    let said = a.sh(&["bogus"]).await.unwrap_err();
    assert!(said.contains("fake adb: shell bogus"), "{said}");
    assert_eq!(
        calls(&root).matches("shell bogus").count(),
        1,
        "a failure that says why is not run again"
    );
    assert_eq!(calls(&root).matches("wait-for-device").count(), waits);
}

// ISS-2426 c1 c4: agent-device rebinds its helper in a session it opened with it; the box keeps the chosen keyboard
#[tokio::test]
async fn iss2426_c1_c4_the_chosen_keyboard_is_set_again_when_the_driver_puts_its_helper_back_and_the_act_says_so(
) {
    let root = Scratch::new("keep");
    let a = phone_of(&root);
    let mut untouched = Outcome {
        exit_code: 0,
        stdout: "Filled 5 chars".into(),
        stderr: String::new(),
        duration_ms: 1,
    };
    a.keep_keyboard(&mut untouched).await;
    assert!(
        untouched.stderr.is_empty() && calls(&root).is_empty(),
        "no keyboard chosen, nothing read"
    );

    assert_eq!(run(&a, "set keyboard gboard").await.exit_code, 0);
    set(&root, "ime", HELPER);
    let mut filled = Outcome {
        exit_code: 0,
        stdout: "Filled 5 chars".into(),
        stderr: String::new(),
        duration_ms: 1,
    };
    a.keep_keyboard(&mut filled).await;
    assert_eq!(filled.exit_code, 0);
    assert!(
        filled
            .stderr
            .contains("agent-device put its automation helper back")
            && filled.stderr.contains(GBOARD),
        "{}",
        filled.stderr
    );
    let read: Value = serde_json::from_str(&run(&a, "phone").await.stdout).unwrap();
    assert_eq!(read["keyboard"]["ime"], GBOARD);
    assert_eq!(read["keyboard"]["real"], true);

    let before = calls(&root).matches("ime set").count();
    let mut again = Outcome {
        exit_code: 0,
        stdout: String::new(),
        stderr: String::new(),
        duration_ms: 1,
    };
    a.keep_keyboard(&mut again).await;
    assert!(again.stderr.is_empty(), "{}", again.stderr);
    assert_eq!(
        calls(&root).matches("ime set").count(),
        before,
        "a kept keyboard is not set again"
    );
}
