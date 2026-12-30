use super::*;

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("bg-room-{name}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn a_room_is_made_onboarded_and_trusted_and_names_its_sandbox_outside_its_own_view() {
    let rooms = scratch("make");
    let dirs = RoomDirs::under(&rooms, "p");
    assert!(
        !dirs.host_file.starts_with(&dirs.root),
        "the room could point the runner's nsenter at another process"
    );
    let repo = rooms.join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    dirs.make(&repo).unwrap();
    let config: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dirs.claude.join(".claude.json")).unwrap()).unwrap();
    assert_eq!(config["hasCompletedOnboarding"], true);
    let trusted = config["projects"]
        .as_object()
        .unwrap()
        .values()
        .any(|p| p["hasTrustDialogAccepted"] == true);
    assert!(trusted, "{config}");
    assert!(dirs.claude.join(".credentials.json").is_file());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&dirs.root), 0o700);
        assert_eq!(mode(&dirs.claude.join(".credentials.json")), 0o600);
    }
    // a second make keeps what the room wrote
    std::fs::write(
        dirs.claude.join(".claude.json"),
        r#"{"hasCompletedOnboarding":true,"kept":1}"#,
    )
    .unwrap();
    dirs.make(&repo).unwrap();
    let again: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dirs.claude.join(".claude.json")).unwrap()).unwrap();
    assert_eq!(again["kept"], 1);
}

/// `forge-runner chat attach <slug>` reaches the room's sessions only through the sandbox the room
/// wrote down: none, or one whose process has ended or been replaced, is refused by name, and a
/// live one runs `claude` in that process's namespaces with that process's environment.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn attach_resolves_the_rooms_own_sandbox_and_runs_with_its_environment() {
    let rooms = scratch("attach");
    let dirs = RoomDirs::under(&rooms, "p");
    let e = Host::of_dirs(dirs.clone()).unwrap_err();
    assert!(e.starts_with("[CHAT_ROOM_UNHOSTED]"), "{e}");

    let mut holder = std::process::Command::new("sleep")
        .arg("30")
        .env_clear()
        .env("CLAUDE_CONFIG_DIR", &dirs.claude)
        .spawn()
        .unwrap();
    let pid = holder.id();
    let file = serde_json::json!({ "holder": pid, "procStart": proc_start(pid).unwrap() });
    std::fs::write(&dirs.host_file, file.to_string()).unwrap();
    let host = Host::of_dirs(dirs.clone()).expect("a live sandbox is the room's");
    assert_eq!(host.holder, pid);

    if let Ok(cmd) = host.command(&["attach".into(), "abc123".into()], &rooms) {
        let std = cmd.as_std();
        let args: Vec<String> = std
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(
            args.windows(2).any(|w| w == ["-t", &pid.to_string()]),
            "{args:?}"
        );
        assert_eq!(args[args.len() - 2..], ["attach", "abc123"]);
        let env: Vec<(String, Option<String>)> = std
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().into_owned(),
                    v.map(|v| v.to_string_lossy().into_owned()),
                )
            })
            .collect();
        assert!(
            env.contains(&(
                "CLAUDE_CONFIG_DIR".into(),
                Some(dirs.claude.to_string_lossy().into_owned())
            )),
            "the command does not run with the room's own config dir: {env:?}"
        );
    }

    let recycled = serde_json::json!({ "holder": pid, "procStart": "1" });
    std::fs::write(&dirs.host_file, recycled.to_string()).unwrap();
    let e = Host::of_dirs(dirs.clone()).unwrap_err();
    assert!(
        e.contains("has ended"),
        "a recycled pid is not the room's: {e}"
    );
    holder.kill().unwrap();
    let _ = holder.wait();
}

/// A room agent's session runs in its sandbox's pid namespace, so its record's pid is not this
/// box's. A message to it is delivered with a receipt all the same, its process found through the
/// record's `pidDomain`. Planted out (the pid read as this box's own), it is refused
/// `PEER_NO_LIVE_PROCESS`.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_room_agents_delivery_in_its_own_pid_namespace_gets_a_receipt() {
    use super::super::peer::tests::fake;
    let Ok(bwrap) = which::which("bwrap") else {
        panic!("BWRAP_UNAVAILABLE: this test needs bubblewrap to open a pid namespace");
    };
    let mut sandbox = std::process::Command::new(bwrap)
        .args(["--unshare-pid", "--dev-bind", "/", "/", "--", "sleep", "30"])
        .spawn()
        .unwrap();
    let outer = sandbox.id();
    let inner = (0..100)
        .find_map(|_| {
            std::thread::sleep(Duration::from_millis(50));
            inner_of(outer)
        })
        .expect("the sandbox's namespace");
    let ns = std::fs::read_link(format!("/proc/{inner}/ns/pid")).unwrap();
    let ns_pid = 1u32; // the namespace's first process

    let dir = scratch("ns");
    let sid = "room-sess-1";
    fake::session(&dir, sid, inner, false).await;
    let sessions = dir.join("sessions");
    let mut record: serde_json::Value =
        serde_json::from_slice(&std::fs::read(sessions.join(format!("{inner}.json"))).unwrap())
            .unwrap();
    record["pid"] = ns_pid.into();
    record["pidDomain"] = format!("linux:test:{}", ns.display()).into();
    std::fs::remove_file(sessions.join(format!("{inner}.json"))).unwrap();
    std::fs::write(sessions.join(format!("{ns_pid}.json")), record.to_string()).unwrap();
    std::fs::rename(
        sessions.join(format!("{inner}.abc.key")),
        sessions.join(format!("{ns_pid}.abc.key")),
    )
    .unwrap();

    let receipt = peer::send_in(&dir, sid, "hello room", Priority::Next)
        .await
        .expect("delivered with a receipt");
    assert_eq!(receipt.pid, ns_pid);

    // the plant: the record read as if its pid were this box's own
    record["pidDomain"] = serde_json::Value::Null;
    std::fs::write(sessions.join(format!("{ns_pid}.json")), record.to_string()).unwrap();
    let e = peer::send_in(&dir, sid, "hello again", Priority::Next)
        .await
        .unwrap_err();
    assert!(
        e.to_string().starts_with("[PEER_NO_LIVE_PROCESS]"),
        "pid {ns_pid} on this box is not the room's session: {e}"
    );
    let _ = sandbox.kill();
    let _ = sandbox.wait();
}

/// `chat attach <slug>` opens the room's session named for `slug`, the live one before a stopped
/// copy, and refuses by name where the room lists none of that name.
#[test]
fn attach_opens_the_session_named_for_the_room() {
    let row = |id: &str, name: &str, pid: Option<u32>, started: i64| BgSession {
        id: Some(id.into()),
        session_id: format!("{id}-conv"),
        cwd: None,
        kind: Some("background".into()),
        name: Some(name.into()),
        pid,
        status: None,
        state: None,
        waiting_for: None,
        started_at: Some(started),
    };
    let roster = vec![
        row("old", "forge-chat-p", None, 9),
        row("live", "forge-chat-p", Some(92), 1),
        row("q", "forge-chat-q", Some(91), 5),
    ];
    assert_eq!(
        attach_target(&roster, "p").unwrap(),
        ("live".to_string(), "live-conv".to_string())
    );
    let e = attach_target(&roster, "other").unwrap_err();
    assert!(e.starts_with("[CHAT_ROOM_NO_SESSION]"), "{e}");
}

/// A synthetic login: the shape Claude Code writes, with made-up tokens.
fn login(access: &str, refresh: &str, expires_at_ms: u64) -> String {
    format!(
        "{{\"claudeAiOauth\":{{\"accessToken\":\"{access}\",\"refreshToken\":\"{refresh}\",\
         \"expiresAt\":{expires_at_ms}}},\"mcpOAuth\":{{\"srv\":{{\"refreshToken\":\"MCP-REFRESH\"}}}}}}"
    )
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

/// ISS-1525: the box's Claude Code refreshes its login by renaming a new file over the old one. A
/// room's copy is brought current in place, so the session reads the new login, and nothing but
/// the one file is copied.
#[test]
fn a_login_renamed_over_on_the_box_reaches_the_room_and_only_that_file_does() {
    let rooms = scratch("login");
    let host_dir = rooms.join("host-claude");
    std::fs::create_dir_all(&host_dir).unwrap();
    std::fs::write(host_dir.join("sessions.json"), "OTHER-HOST-FILE").unwrap();
    let host = host_dir.join(".credentials.json");
    let far = now_ms() + 3_600_000;
    std::fs::write(&host, login("ACCESS-ONE", "REFRESH-ONE", far)).unwrap();
    let dirs = RoomDirs::under(&rooms.join("rooms"), "p");
    let repo = rooms.join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    dirs.make(&repo).unwrap();
    let mine = dirs.claude.join(".credentials.json");

    assert!(dirs.sync_login(&host).unwrap());
    assert!(std::fs::read_to_string(&mine)
        .unwrap()
        .contains("ACCESS-ONE"));
    assert!(
        !dirs.sync_login(&host).unwrap(),
        "an unchanged login is no write"
    );

    // a session already holds the room's file open, as a resident one does
    let held = std::fs::File::open(&mine).unwrap();
    let fresh = host_dir.join(".credentials.json.tmp");
    std::fs::write(&fresh, login("ACCESS-TWO", "REFRESH-TWO", far)).unwrap();
    std::fs::rename(&fresh, &host).unwrap();
    assert!(dirs.sync_login(&host).unwrap());
    assert!(std::fs::read_to_string(&mine)
        .unwrap()
        .contains("ACCESS-TWO"));
    drop(held);
    assert!(!dirs.claude.join("sessions.json").exists());

    // no login on the box leaves the room's file as it was
    std::fs::remove_file(&host).unwrap();
    assert!(!dirs.sync_login(&host).unwrap());
    assert!(std::fs::read_to_string(&mine)
        .unwrap()
        .contains("ACCESS-TWO"));
}

/// ISS-1530: a room's copy carries the access token only. A room copy whose token expires in two
/// minutes holds no refresh token anywhere (so nothing in the room can rotate the box's), the
/// host's file is never written, and it still reads as it did. Red on dev.14, which copied the
/// file whole.
#[test]
fn a_room_copy_expiring_in_two_minutes_holds_no_refresh_token_and_the_host_file_is_untouched() {
    let rooms = scratch("norefresh");
    let host_dir = rooms.join("host-claude");
    std::fs::create_dir_all(&host_dir).unwrap();
    let host = host_dir.join(".credentials.json");
    let body = login("ACCESS-NEAR", "REFRESH-SECRET", now_ms() + 120_000);
    std::fs::write(&host, &body).unwrap();
    let before = std::fs::metadata(&host).unwrap().modified().unwrap();
    let dirs = RoomDirs::under(&rooms.join("rooms"), "p");
    let repo = rooms.join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    dirs.make(&repo).unwrap();

    assert!(dirs.sync_login(&host).unwrap());
    let copy = std::fs::read_to_string(dirs.claude.join(".credentials.json")).unwrap();
    assert!(copy.contains("ACCESS-NEAR"), "{copy}");
    assert!(
        !copy.contains("REFRESH-SECRET"),
        "refresh token copied: {copy}"
    );
    assert!(
        !copy.contains("MCP-REFRESH"),
        "nested refresh token copied: {copy}"
    );
    assert!(!copy.contains("refreshToken"), "{copy}");
    // the host's file is as it was
    assert_eq!(std::fs::read_to_string(&host).unwrap(), body);
    assert_eq!(
        std::fs::metadata(&host).unwrap().modified().unwrap(),
        before
    );
    // and the room can see its token is about to lapse, so the turn waits for the host
    assert!(dirs.login_expires_within(std::time::Duration::from_secs(300)));
    assert!(!dirs.login_expires_within(std::time::Duration::from_secs(60)));
}

#[test]
fn a_host_login_that_is_not_json_is_refused_by_name_and_never_copied_whole() {
    let rooms = scratch("shape");
    let host = rooms.join("host-credentials.json");
    std::fs::write(&host, "NOT-JSON-WITH-REFRESH-SECRET").unwrap();
    let dirs = RoomDirs::under(&rooms.join("rooms"), "p");
    let repo = rooms.join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    dirs.make(&repo).unwrap();
    let e = dirs.sync_login(&host).unwrap_err();
    assert!(e.starts_with("[CHAT_ROOM_LOGIN_SHAPE]"), "{e}");
    assert!(
        !std::fs::read_to_string(dirs.claude.join(".credentials.json"))
            .unwrap()
            .contains("SECRET")
    );
}

/// ISS-1530: the sandbox binds the real file's directory, not the launcher link's, so a room's
/// `claude` is run at the resolved path.
#[cfg(unix)]
#[test]
fn a_room_runs_claude_at_the_path_its_launcher_link_resolves_to() {
    let dir = scratch("claudepath");
    let real_dir = dir.join("share/versions");
    std::fs::create_dir_all(&real_dir).unwrap();
    let real = real_dir.join("2.1.0");
    std::fs::write(&real, "#!/bin/sh\n").unwrap();
    let bin = dir.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let link = bin.join("claude");
    std::os::unix::fs::symlink(&real, &link).unwrap();
    assert_eq!(
        room_claude_path(link.to_str().unwrap()),
        real.canonicalize().unwrap()
    );
    assert_eq!(
        room_claude_path("claude"),
        PathBuf::from("claude"),
        "a bare name that resolves nowhere stays as it is"
    );
}

/// ISS-1525: the copy is renamed into place, never truncated where a session may read it, and no
/// scratch file is left in the room's config dir. A copy an older runner left whole is seen.
#[cfg(unix)]
#[test]
fn the_login_copy_is_renamed_into_place_and_a_whole_old_copy_is_seen() {
    let rooms = scratch("atomic");
    let host = rooms.join("host-credentials.json");
    std::fs::write(&host, login("ACCESS-A", "REFRESH-A", now_ms() + 3_600_000)).unwrap();
    let dirs = RoomDirs::under(&rooms.join("rooms"), "p");
    let repo = rooms.join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    dirs.make(&repo).unwrap();
    let mine = dirs.claude.join(".credentials.json");
    let held = std::fs::File::open(&mine).unwrap();
    assert!(dirs.sync_login(&host).unwrap());
    let ino =
        |p: &std::path::Path| std::os::unix::fs::MetadataExt::ino(&std::fs::metadata(p).unwrap());
    assert_ne!(
        ino(&mine),
        std::os::unix::fs::MetadataExt::ino(&held.metadata().unwrap()),
        "a copy written in place is a torn read for a session mid-read"
    );
    assert!(!dirs.claude.join(".credentials.json.sync").exists());
    assert!(!dirs.login_carries_refresh_token());
    std::fs::write(&mine, "{\"refreshToken\":\"OLD-WHOLE-COPY\"}").unwrap();
    assert!(dirs.login_carries_refresh_token());
}

/// A room whose sandbox reads as running (a `sleep` holding its place), its `claude` the test's
/// fake ([`Host::claude`]).
#[cfg(target_os = "linux")]
fn hosted_room(tag: &str) -> (Host, std::process::Child) {
    let rooms = scratch(tag);
    let dirs = RoomDirs::under(&rooms, "p");
    std::fs::create_dir_all(&dirs.root).unwrap();
    let holder = std::process::Command::new("sleep")
        .arg("30")
        .spawn()
        .unwrap();
    let pid = holder.id();
    let file = serde_json::json!({ "holder": pid, "procStart": proc_start(pid).unwrap() });
    std::fs::write(&dirs.host_file, file.to_string()).unwrap();
    (Host::of_dirs(dirs).unwrap(), holder)
}

#[cfg(target_os = "linux")]
fn room_entry(id: &str, sid: &str, name: &str, live: bool) -> String {
    let pid = if live { r#""pid":999999999,"# } else { "" };
    format!(
        r#"{{{pid}"id":"{id}","kind":"background","sessionId":"{sid}","name":"{name}","state":"blocked","startedAt":5}}"#
    )
}

/// Criterion 4 of ISS-2382: a room agent's stopped session is taken off the room's list once it
/// reads ended, its conversation kept for a later session to resume.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_room_agents_stopped_session_is_removed_from_the_rooms_list() {
    use super::super::fake_claude::FakeClaude;
    let name = "forge-chat-room-rm";
    let (host, mut holder) = hosted_room("room-rm");
    let fake = FakeClaude::listing("room-rm", &[room_entry("r1", "room-rm-s1", name, true)]);
    fake.on_stop_entry(&room_entry("r1", "room-rm-s1", name, false));
    host.stop("r1").await.unwrap();
    assert_eq!(fake.calls("stops").trim(), "r1");
    assert!(
        fake.listed_ids().is_empty(),
        "the room's stopped session is still listed"
    );
    assert!(fake.keeps_conversation("room-rm-s1"));
    let _ = holder.kill();
    let _ = holder.wait();
}

/// Criterion 4 of ISS-2382: starting a room agent over three ended entries of its name leaves
/// one, the one started.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_room_agent_started_over_stale_entries_leaves_one_entry_of_its_name() {
    use super::super::fake_claude::FakeClaude;
    let name = "forge-chat-room-converge";
    let (host, mut holder) = hosted_room("room-converge");
    let fake = FakeClaude::listing(
        "room-converge",
        &[
            room_entry("q1", "room-converge-s1", name, false),
            room_entry("q2", "room-converge-s2", name, false),
            room_entry("q3", "room-converge-s3", name, false),
        ],
    );
    let launch = BgLaunch {
        name: name.to_string(),
        cwd: fake.dir.clone(),
        settings: fake.dir.join("room.settings.json"),
        permission_mode: "default".into(),
        prompt: Some("first turn".into()),
        ..BgLaunch::default()
    };
    let started = host.start(&launch).await.unwrap();
    assert_eq!(fake.listed_ids(), [started.id]);
    let _ = holder.kill();
    let _ = holder.wait();
}
