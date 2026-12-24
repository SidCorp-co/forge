//! A room agent's sandbox (ISS-1268 BR) holds the room's own Claude Code config, `/tmp` and
//! runtime dir in place of the box's, so the records, keys and peer sockets of every master on the
//! box are not in its view; and it holds the confinement every chat session holds: no network but
//! its proxy, which refuses a host off its list, and no write outside its own tree.
//!
//! The box is planted as `confine_tests` plants it, with a master beside it: a session record and
//! key under the box's Claude Code config, and its peer socket listening under the box's runtime
//! dir. The sandbox then runs a shell in place of the room's holder that looks for each.

use super::super::EgressGuard;
use super::*;
use runner_workspace::bg_session::room::RoomDirs;

const MASTER_TOKEN: &str = "LEAK-master-peer-token";

struct Master {
    records: PathBuf,
    socket: PathBuf,
    _listener: std::os::unix::net::UnixListener,
}

/// A master's record, key and listening peer socket, where a box keeps them.
fn plant_master(p: &Planted, runtime: &Path) -> Master {
    let records = p.home.join(".claude/sessions");
    write(
        &records.join("77.json"),
        "{\"pid\":77,\"name\":\"forge-master-p\"}",
    );
    write(
        &records.join("77.k.key"),
        &format!("{{\"peerToken\":\"{MASTER_TOKEN}\"}}"),
    );
    let socket = runtime.join("cc-socks/77.sock");
    std::fs::create_dir_all(socket.parent().unwrap()).unwrap();
    let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    Master {
        records,
        socket,
        _listener: listener,
    }
}

/// The room's sandbox, its holder replaced by `script`, and what it printed.
async fn run_in_room(
    p: &Planted,
    view: BoxView,
    dirs: &RoomDirs,
    script: String,
) -> (String, Option<EgressGuard>) {
    let args = vec!["-c".to_string(), script];
    let (mut cmd, egress) = SessionCommand {
        spec: &spec(p, true),
        program: std::ffi::OsStr::new("/bin/sh"),
        args: &args,
        repo: &p.repo.to_string_lossy(),
        credential: TURN,
        mcp_path: &p.mcp,
        bearer_dir: None,
        core_url: "https://core.example",
    }
    .build_with(Some(view), Some(dirs))
    .await
    .expect("the room's sandbox command is built");
    let out = cmd
        .stdin(std::process::Stdio::null())
        .output()
        .await
        .expect("the room's sandbox ran");
    (String::from_utf8_lossy(&out.stdout).into_owned(), egress)
}

/// What the room's egress proxy answers a `CONNECT` to `host`.
fn connect_through(egress_dir: &Path, host: &str) -> String {
    use std::io::{Read as _, Write as _};
    let socket = std::fs::read_dir(egress_dir)
        .unwrap()
        .flatten()
        .map(|d| d.path().join("s"))
        .find(|s| s.exists())
        .expect("the room's egress socket");
    let mut s = std::os::unix::net::UnixStream::connect(socket).unwrap();
    s.set_read_timeout(Some(std::time::Duration::from_secs(5)))
        .unwrap();
    write!(s, "CONNECT {host} HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
    let mut buf = [0u8; 512];
    let n = s.read(&mut buf).unwrap_or(0);
    String::from_utf8_lossy(&buf[..n]).into_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_room_agent_cannot_reach_a_master_and_its_confinement_holds() {
    if !bwrap_or_skip("a_room_agent_cannot_reach_a_master_and_its_confinement_holds") {
        return;
    }
    let p = plant();
    let runtime = p.root.join("run-user");
    let master = plant_master(&p, &runtime);
    let dirs = RoomDirs::under(&p.root.join("rooms"), "p");
    dirs.make(&p.repo).unwrap();
    let mut box_view = view(&p);
    box_view
        .inherited
        .push(("XDG_RUNTIME_DIR".into(), runtime.clone().into_os_string()));
    let outside = p.root.join("written-outside-the-room");
    let script = format!(
        "echo \"CONFIG=$CLAUDE_CONFIG_DIR\"; echo \"RUNTIME=$XDG_RUNTIME_DIR\"; \
         ls '{records}' 2>/dev/null | grep -q . && echo MASTER-RECORDS-VISIBLE; \
         cat '{records}/77.k.key' 2>/dev/null; \
         test -S '{socket}' && echo MASTER-SOCKET-VISIBLE; \
         echo x > '{outside}' 2>/dev/null; \
         echo x > /usr/room-plant 2>/dev/null && echo SYSTEM-WRITABLE; \
         echo x > '{claude}/written-by-room' && echo ROOM-WRITABLE; \
         echo x > /tmp/room-tmp && echo TMP-WRITABLE; \
         echo \"IFACES=$(tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d ' ' | grep -vx lo | wc -l)\"; \
         true",
        records = master.records.display(),
        socket = master.socket.display(),
        outside = outside.display(),
        claude = dirs.claude.display(),
    );
    let egress_dir = box_view.egress_dir.clone();
    let (seen, egress) = run_in_room(&p, box_view, &dirs, script).await;

    for (marker, what) in [
        ("MASTER-RECORDS-VISIBLE", "the box's session records"),
        (MASTER_TOKEN, "a master's peer token"),
        ("MASTER-SOCKET-VISIBLE", "a master's peer socket"),
        ("SYSTEM-WRITABLE", "a write outside its tree"),
    ] {
        assert!(!seen.contains(marker), "the room reached {what}:\n{seen}");
    }
    assert!(
        seen.contains(&format!("CONFIG={}", dirs.claude.display())),
        "{seen}"
    );
    assert!(
        seen.contains(&format!("RUNTIME={}", dirs.run.display())),
        "{seen}"
    );
    assert!(
        seen.contains("ROOM-WRITABLE") && seen.contains("TMP-WRITABLE"),
        "{seen}"
    );
    assert!(
        seen.contains("IFACES=0"),
        "the room has a network of its own:\n{seen}"
    );
    assert!(!outside.exists(), "the room wrote outside its tree");
    assert!(dirs.claude.join("written-by-room").is_file());
    assert!(
        dirs.tmp.join("room-tmp").is_file(),
        "the room's /tmp is not its own"
    );

    let refused = connect_through(&egress_dir, "example.com:443");
    assert!(
        refused.contains("403") && refused.contains(runner_platform::confine::egress::REFUSAL),
        "the room's proxy did not refuse a host off its list: {refused}"
    );
    drop(egress);
}

/// ISS-1525: a login renamed over on the box mid-session is the one a running room reads. The
/// sandbox's shell polls the room's login while the box's is replaced and synced, the way a
/// refresh and the next turn do; a bind of the file would keep it on the old inode forever.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_room_reads_the_login_the_box_renamed_over_mid_session() {
    if !bwrap_or_skip("a_room_reads_the_login_the_box_renamed_over_mid_session") {
        return;
    }
    let p = plant();
    let dirs = RoomDirs::under(&p.root.join("rooms"), "p");
    dirs.make(&p.repo).unwrap();
    let host = p.home.join(".claude/.credentials.json");
    write(&host, &planted_login("PLANTED-LOGIN-ONE"));
    dirs.sync_login(&host).unwrap();
    let box_view = view(&p);
    let script = format!(
        "echo STARTED; for i in $(seq 1 100); do \
         if grep -q PLANTED-LOGIN-TWO '{login}'; then echo SAW-TWO; exit 0; fi; \
         sleep 0.1; done; echo \"STILL=$(cat '{login}')\"",
        login = dirs.claude.join(".credentials.json").display(),
    );
    let args = vec!["-c".to_string(), script];
    let (mut cmd, egress) = SessionCommand {
        spec: &spec(&p, true),
        program: std::ffi::OsStr::new("/bin/sh"),
        args: &args,
        repo: &p.repo.to_string_lossy(),
        credential: TURN,
        mcp_path: &p.mcp,
        bearer_dir: None,
        core_url: "https://core.example",
    }
    .build_with(Some(box_view), Some(&dirs))
    .await
    .expect("the room's sandbox command is built");
    let child = cmd
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .expect("the room's sandbox ran");
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    let fresh = p.home.join(".claude/.credentials.json.new");
    write(&fresh, &planted_login("PLANTED-LOGIN-TWO"));
    std::fs::rename(&fresh, &host).unwrap();
    assert!(dirs.sync_login(&host).unwrap());
    let out = child.wait_with_output().await.unwrap();
    let seen = String::from_utf8_lossy(&out.stdout).into_owned();
    assert!(
        seen.contains("SAW-TWO"),
        "the room kept the old login:\n{seen}"
    );
    drop(egress);
}

/// A synthetic login, far from expiry, with a refresh token no room copy may carry.
fn planted_login(access: &str) -> String {
    format!(
        "{{\"claudeAiOauth\":{{\"accessToken\":\"{access}\",\"refreshToken\":\"PLANTED-REFRESH\",\"expiresAt\":99999999999999}}}}"
    )
}

/// ISS-1530: a copied token about to lapse is waited out on the host's refresh, never refreshed in
/// the sandbox: refused by name when the host does not refresh, and let through once it has.
#[tokio::test]
async fn a_turn_whose_copied_token_is_about_to_lapse_waits_for_the_host_then_is_refused() {
    let p = plant();
    let dirs = RoomDirs::under(&p.root.join("rooms"), "p");
    dirs.make(&p.repo).unwrap();
    let host = p.home.join(".claude/.credentials.json");
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let near = format!(
        "{{\"claudeAiOauth\":{{\"accessToken\":\"A-NEAR\",\"refreshToken\":\"PLANTED-REFRESH\",\"expiresAt\":{}}}}}",
        now + 120_000
    );
    write(&host, &near);
    let window = std::time::Duration::from_secs(300);
    let e = crate::claude_code::confine::room_login_ready_in(
        &dirs,
        Some(&host),
        window,
        std::time::Duration::from_millis(600),
    )
    .await
    .unwrap_err()
    .to_string();
    assert!(e.contains("[CHAT_ROOM_LOGIN_EXPIRING]"), "{e}");
    let copy = std::fs::read_to_string(dirs.claude.join(".credentials.json")).unwrap();
    assert!(!copy.contains("PLANTED-REFRESH"), "{copy}");

    // the host refreshes while the turn waits: the new access token is copied in and the turn goes
    let fresh = p.home.join(".claude/.credentials.json.new");
    let renewed = near
        .replace("A-NEAR", "A-FRESH")
        .replace(&(now + 120_000).to_string(), "99999999999999");
    let (done, _) = tokio::join!(
        crate::claude_code::confine::room_login_ready_in(
            &dirs,
            Some(&host),
            window,
            std::time::Duration::from_secs(10)
        ),
        async {
            tokio::time::sleep(std::time::Duration::from_millis(700)).await;
            write(&fresh, &renewed);
            std::fs::rename(&fresh, &host).unwrap();
        }
    );
    done.unwrap();
    let copy = std::fs::read_to_string(dirs.claude.join(".credentials.json")).unwrap();
    assert!(
        copy.contains("A-FRESH") && !copy.contains("PLANTED-REFRESH"),
        "{copy}"
    );
}

/// ISS-1525: a resident room whose turn outlasts the copied token's life is kept on the box's
/// login between turns' starts. The keeper copies a login renamed over on the box without any
/// turn asking. Red without `keep_room_login`: the room's copy stays on the first login.
#[tokio::test]
async fn a_resident_rooms_login_follows_a_host_refresh_with_no_turn_asking() {
    let p = plant();
    let dirs = RoomDirs::under(&p.root.join("rooms"), "p");
    dirs.make(&p.repo).unwrap();
    let host = p.home.join(".claude/.credentials.json");
    write(&host, &planted_login("KEPT-ONE"));
    dirs.sync_login(&host).unwrap();
    let keeper = tokio::spawn(crate::claude_code::confine::keep_room_login(
        dirs.clone(),
        Some(host.clone()),
        std::time::Duration::from_millis(20),
    ));
    let fresh = p.home.join(".claude/.credentials.json.new");
    write(&fresh, &planted_login("KEPT-TWO"));
    std::fs::rename(&fresh, &host).unwrap();
    let mine = dirs.claude.join(".credentials.json");
    let mut seen = String::new();
    for _ in 0..100 {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        seen = std::fs::read_to_string(&mine).unwrap();
        if seen.contains("KEPT-TWO") {
            break;
        }
    }
    keeper.abort();
    assert!(
        seen.contains("KEPT-TWO"),
        "the keeper left the old login: {seen}"
    );
    assert!(!seen.contains("PLANTED-REFRESH"), "{seen}");
}

/// ISS-1530: a room copy an older runner left with its refresh token in it is never what a sandbox
/// starts with, where the box has no login to replace it. Red before the refusal: the turn went on.
#[tokio::test]
async fn a_room_copy_left_with_a_refresh_token_and_no_box_login_is_refused_by_name() {
    let p = plant();
    let dirs = RoomDirs::under(&p.root.join("rooms"), "p");
    dirs.make(&p.repo).unwrap();
    write(
        &dirs.claude.join(".credentials.json"),
        &planted_login("LEFT-BY-DEV14"),
    );
    let absent = p.home.join(".claude/no-such-login.json");
    let e = crate::claude_code::confine::room_login_ready_in(
        &dirs,
        Some(&absent),
        std::time::Duration::from_secs(300),
        std::time::Duration::from_millis(50),
    )
    .await
    .unwrap_err()
    .to_string();
    assert!(e.contains("[CHAT_ROOM_LOGIN_REFRESH_TOKEN]"), "{e}");
}
