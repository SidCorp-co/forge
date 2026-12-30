use super::*;
use crate::testkit::{box_id, Scratch};

const UDID: &str = "A1B2C3D4-0000-4000-8000-00000000AB12";

const LIST: &str = r#"{"devicetypes":[],"runtimes":[{"identifier":"com.apple.CoreSimulator.SimRuntime.iOS-18-2","platform":"iOS","version":"18.2","isAvailable":true,"name":"iOS 18.2","supportedDeviceTypes":[{"identifier":"com.apple.CoreSimulator.SimDeviceType.iPhone-16","name":"iPhone 16","productFamily":"iPhone"}]}]}"#;

fn png(w: u32, h: u32) -> Vec<u8> {
    let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
    b.extend(w.to_be_bytes());
    b.extend(h.to_be_bytes());
    b.extend([8, 6, 0, 0, 0]);
    b
}

pub(crate) struct Mac {
    pub(crate) root: Scratch,
    log: PathBuf,
}

impl Mac {
    pub(crate) fn new(platform: &str) -> Self {
        let root = Scratch::new("ios");
        let log = root.path().join("calls.log");
        let p = root.path();
        std::fs::write(p.join("list.json"), LIST).unwrap();
        std::fs::write(p.join("shot.png"), png(1179, 2556)).unwrap();
        std::fs::write(p.join("state"), "Booted").unwrap();
        let app = p.join("build/SidPeak.app");
        std::fs::create_dir_all(&app).unwrap();
        let info = format!(
            r#"{{"CFBundleIdentifier":"com.sidpeak.mobile","DTPlatformName":"{platform}"}}"#
        );
        std::fs::write(app.join("Info.plist"), info).unwrap();
        let tarred = std::process::Command::new("tar")
            .args(["-czf", "sidpeak.tar.gz", "-C", "build", "SidPeak.app"])
            .current_dir(p)
            .status()
            .unwrap();
        assert!(tarred.success());
        let (l, d) = (log.display(), p.display());
        root.script(
            "bin/xcrun",
            &format!(
                r#"echo "xcrun $*" >> {l}
for a; do last=$a; done
case "$*" in
  "simctl list -j runtimes devicetypes") cat {d}/list.json ;;
  "simctl list -j devices") printf '{{"devices":{{"r":[{{"udid":"{UDID}","state":"%s"}}]}}}}' "$(cat {d}/state)" ;;
  "simctl create "*) echo {UDID} ;;
  *recordVideo*) trap 'echo mp4 > "$last"; exit 0' INT; while :; do sleep 0.05; done ;;
  *screenshot*) cp {d}/shot.png "$last" ;;
esac"#
            ),
        );
        root.script(
            "bin/plutil",
            &format!("echo \"plutil $*\" >> {l}; cat \"$5\""),
        );
        root.script(
            "bin/agent-device",
            &format!(
                r#"echo "agent-device $*" >> {l}
if [ "$1" = screenshot ]; then cp {d}/shot.png "$2"; echo "Saved $2"; fi"#
            ),
        );
        Self { root, log }
    }

    fn ios(&self) -> Ios {
        self.ios_as(box_id())
    }

    pub(crate) fn ios_as(&self, id: &str) -> Ios {
        let bin = self.root.path().join("bin");
        let tools = Tools {
            xcrun: bin.join("xcrun"),
            plutil: bin.join("plutil"),
            tar: PathBuf::from("tar"),
            agent_device: bin.join("agent-device"),
            node_dir: None,
            device: None,
        };
        Ios::new(id, tools, self.root.path().join("box"))
    }

    fn calls(&self) -> Vec<String> {
        std::fs::read_to_string(&self.log)
            .unwrap_or_default()
            .lines()
            .map(str::to_string)
            .collect()
    }

    fn archive(&self) -> String {
        self.root
            .path()
            .join("sidpeak.tar.gz")
            .display()
            .to_string()
    }
}

#[tokio::test]
async fn an_ios_box_makes_boots_installs_and_answers_once_the_app_shows_its_first_screen() {
    let mac = Mac::new("iphonesimulator");
    let ios = mac.ios();
    ios.open(Some(&mac.archive()), None, Duration::from_secs(20))
        .await
        .unwrap();
    let calls = mac.calls();
    let at = |prefix: &str| {
        calls
            .iter()
            .position(|c| c.starts_with(prefix))
            .unwrap_or_else(|| panic!("no `{prefix}` in {calls:#?}"))
    };
    let made = at("xcrun simctl create forge-box-");
    assert!(calls[made]
        .ends_with("SimDeviceType.iPhone-16 com.apple.CoreSimulator.SimRuntime.iOS-18-2"));
    let installed = at(&format!("xcrun simctl install {UDID} "));
    assert!(
        calls[installed].ends_with("/box/app/SidPeak.app"),
        "{}",
        calls[installed]
    );
    let opened = at("agent-device open com.sidpeak.mobile --foreground --platform ios --udid");
    assert!(at("xcrun simctl list -j runtimes") < made);
    assert!(made < at(&format!("xcrun simctl boot {UDID}")));
    assert!(at(&format!("xcrun simctl bootstatus {UDID} -b")) < installed);
    assert!(installed < opened);
    assert_eq!(ios.udid().as_deref(), Some(UDID));
    assert_eq!(ios.size(), (393, 852));
}

#[tokio::test]
async fn a_build_for_a_physical_iphone_fails_the_open_by_name_and_installs_nothing() {
    let mac = Mac::new("iphoneos");
    let ios = mac.ios();
    let err = ios
        .open(Some(&mac.archive()), None, Duration::from_secs(20))
        .await
        .unwrap_err();
    assert!(
        err.starts_with("this .app is built for iphoneos, a physical device"),
        "{err}"
    );
    assert!(!mac.calls().iter().any(|c| c.contains("simctl install")));
    ios.stop(false).await;
    let calls = mac.calls();
    assert!(
        calls.contains(&format!("xcrun simctl shutdown {UDID}")),
        "{calls:#?}"
    );
    assert!(
        calls.contains(&format!("xcrun simctl delete {UDID}")),
        "{calls:#?}"
    );
}

#[tokio::test]
async fn taps_typing_and_scrolls_reach_the_simulator_and_each_screenshot_is_a_png_of_its_own() {
    let mac = Mac::new("iphonesimulator");
    let ios = mac.ios();
    ios.open(None, Some("sidpeak://home"), Duration::from_secs(20))
        .await
        .unwrap();
    assert!(mac
        .calls()
        .contains(&format!("xcrun simctl openurl {UDID} sidpeak://home")));
    let argv = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    for a in [
        &["press", "@e3"][..],
        &["fill", "@e4", "Tuyền"],
        &["scroll", "down"],
    ] {
        let o = act::run(ios.driver(&argv(a)), Duration::from_secs(10)).await;
        assert_eq!(o.exit_code, 0, "{o:?}");
    }
    let tail = format!("--platform ios --udid {UDID}");
    for want in ["press @e3", "fill @e4 Tuyền", "scroll down"] {
        assert!(
            mac.calls().contains(&format!("agent-device {want} {tail}")),
            "{want}"
        );
    }
    let mut shots = Vec::new();
    for _ in 0..2 {
        let o = act::run(ios.driver(&argv(&["screenshot"])), Duration::from_secs(10)).await;
        let path = o.stdout.trim().strip_prefix("Saved ").unwrap().to_string();
        assert_eq!(png_size(&std::fs::read(&path).unwrap()), Some((1179, 2556)));
        shots.push(path);
    }
    assert_ne!(shots[0], shots[1]);
    assert!(shots.iter().all(|s| s.contains("/box/shots/")), "{shots:?}");
    let named = argv(&["screenshot", "/Users/qa/home.png", "--scale", "0.5"]);
    assert_eq!(shot_args(&named, &ios.shots()), named);
    let out = argv(&["screenshot", "--out", "/Users/qa/o.png"]);
    assert_eq!(
        shot_target(&out, &ios.shots()).1,
        Some(PathBuf::from("/Users/qa/o.png"))
    );
    assert_eq!(shot_target(&argv(&["snapshot"]), &ios.shots()).1, None);
}

#[tokio::test]
async fn a_simulator_no_longer_booted_is_said_and_a_recording_closes_into_a_segment() {
    let mac = Mac::new("iphonesimulator");
    let ios = mac.ios();
    ios.open(None, None, Duration::from_secs(20)).await.unwrap();
    ios.alive().await.unwrap();
    ios.record_on().await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    let started = SystemTime::now();
    ios.record_off(started).await.unwrap();
    let segs = std::fs::read_dir(mac.root.path().join("box"))
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("seg-"))
        .count();
    assert_eq!(segs, 1);
    std::fs::write(mac.root.path().join("state"), "Shutdown").unwrap();
    let gone = ios.alive().await.unwrap_err();
    assert_eq!(
        gone,
        format!("the simulator {UDID} is Shutdown, not Booted")
    );
}

#[tokio::test]
async fn the_view_sends_each_changed_screen_as_a_frame_a_browser_viewer_reads() {
    use base64::Engine;
    use futures_util::StreamExt;
    let (ours, theirs) = tokio::io::duplex(1 << 16);
    let mut n = 0u8;
    tokio::spawn(serve_frames(ours, Duration::from_millis(20), move || {
        n = n.saturating_add(1);
        let bytes = if n < 3 {
            vec![0xff, 0xd8, 0xff, 1]
        } else {
            vec![0xff, 0xd8, 0xff, 2]
        };
        async move { Ok(bytes) }
    }));
    let (mut ws, _) = tokio_tungstenite::client_async("ws://127.0.0.1/", theirs)
        .await
        .unwrap();
    let mut frames = Vec::new();
    while frames.len() < 2 {
        let m = ws.next().await.unwrap().unwrap();
        frames.push(serde_json::from_str::<Value>(m.to_text().unwrap()).unwrap());
    }
    assert_eq!(frames[0]["type"], "frame");
    assert_eq!(
        (frames[0]["seq"].as_u64(), frames[1]["seq"].as_u64()),
        (Some(1), Some(2))
    );
    let data = base64::engine::general_purpose::STANDARD
        .decode(frames[1]["data"].as_str().unwrap())
        .unwrap();
    assert_eq!(data, vec![0xff, 0xd8, 0xff, 2]);
}

#[test]
fn an_app_is_read_as_a_bundle_an_archive_or_a_download_and_anything_else_is_refused() {
    assert_eq!(
        source_of("/Users/qa/SidPeak.app"),
        Ok(Source::App("/Users/qa/SidPeak.app".into()))
    );
    assert_eq!(
        source_of("/Users/qa/b.tar.gz"),
        Ok(Source::Archive("/Users/qa/b.tar.gz".into()))
    );
    assert_eq!(
        source_of("https://expo.dev/artifacts/eas/x.tar.gz?sig=1"),
        Ok(Source::Download {
            url: "https://expo.dev/artifacts/eas/x.tar.gz?sig=1".into(),
            file: "build.tar.gz"
        })
    );
    assert!(source_of("https://expo.dev/b.ipa")
        .unwrap_err()
        .contains("neither a .app"));
    assert!(source_of("relative/SidPeak.app").is_err());
    assert_eq!(
        bundle_of(r#"{"CFBundleIdentifier":"com.a"}"#),
        Ok("com.a".into())
    );
    assert!(bundle_of("{}")
        .unwrap_err()
        .contains("no CFBundleIdentifier"));
    assert_eq!(pick(LIST, None).unwrap().device_name, "iPhone 16");
    assert_eq!(pick(r#"{"runtimes":[]}"#, None).unwrap_err(), NO_RUNTIME);
    assert_eq!(points_of((750, 1334)), (375, 667));
}
