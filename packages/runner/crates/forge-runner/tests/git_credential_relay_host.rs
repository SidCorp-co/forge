//! The git-credential helper sends nothing, and no device credential, to a core other than the one
//! git's relay request names (ISS-2055): read through the built binary against a local listener.

use std::io::Write;
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn helper(core_url: &str, host: &str, path: &str) -> (Output, Scratch) {
    helper_op("get", core_url, host, path)
}

fn helper_op(op: &str, core_url: &str, host: &str, path: &str) -> (Output, Scratch) {
    helper_out(op, core_url, host, path, Stdio::piped())
}

fn helper_out(
    op: &str,
    core_url: &str,
    host: &str,
    path: &str,
    stdout: Stdio,
) -> (Output, Scratch) {
    let dir = std::env::temp_dir().join(format!("frgc-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("config.toml"),
        format!("core_url = \"{core_url}\"\n"),
    )
    .unwrap();
    std::fs::write(
        dir.join("credentials.json"),
        r#"{"device_token":"dev-secret"}"#,
    )
    .unwrap();
    let mut command = Command::new(env!("CARGO_BIN_EXE_forge-runner"));
    command.args(["git-credential", op]).env_clear();
    // Windows opens no socket in a process that does not know its system directory
    if let Some(root) = std::env::var_os("SystemRoot") {
        command.env("SystemRoot", root);
    }
    let mut child = command
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", &dir)
        .env("FORGE_RUNNER_CONFIG_DIR", &dir)
        .env("FORGE_RUNNER_CRED_STORE", "file")
        .stdin(Stdio::piped())
        .stdout(stdout)
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    write!(
        child.stdin.take().unwrap(),
        "protocol=https\nhost={host}\npath={path}\n\n"
    )
    .unwrap();
    (child.wait_with_output().unwrap(), Scratch(dir))
}

const RELAY: &str = "api/git/gitlab.com/thanhnguyen21/sidchat.git";

#[test]
fn a_relay_request_for_another_core_is_refused_and_nothing_is_sent() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let core = format!("http://{}", listener.local_addr().unwrap());
    let (out, _s) = helper(&core, "forge-dev-api.sidcorp.co", RELAY);
    let err = String::from_utf8_lossy(&out.stderr);
    assert!(err.contains("REFUSED"), "stderr: {err}");
    assert!(
        err.contains("forge-dev-api.sidcorp.co") && err.contains("127.0.0.1"),
        "{err}"
    );
    assert!(out.stdout.is_empty());
    assert!(
        listener.accept().is_err(),
        "the helper contacted the other core"
    );
}

#[test]
fn a_relay_request_for_its_own_core_is_sent_there() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let (sent, seen) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let (mut conn, _) = listener.accept().unwrap();
        let mut buf = [0u8; 4096];
        let n = std::io::Read::read(&mut conn, &mut buf).unwrap();
        let _ = conn.write_all(
            b"HTTP/1.1 403 Forbidden\r\ncontent-type: application/json\r\ncontent-length: 20\r\nconnection: close\r\n\r\n{\"message\":\"no bind\"}",
        );
        let _ = sent.send(String::from_utf8_lossy(&buf[..n]).to_string());
    });
    let (out, _s) = helper(&format!("http://{addr}"), &addr.to_string(), RELAY);
    let err = String::from_utf8_lossy(&out.stderr);
    assert!(!err.contains("REFUSED"), "stderr: {err}");
    // the helper has ended, so a request it sent is already here: one it never sent fails, naming
    // what the helper said, where waiting on the listener held the whole run until it was cancelled
    let seen = seen
        .recv_timeout(std::time::Duration::from_secs(10))
        .unwrap_or_else(|_| panic!("the helper sent its core nothing; stderr: {err}"));
    assert!(
        seen.starts_with("POST /api/devices/me/git-credential"),
        "{seen}"
    );
}

const TICKET_BODY: &str = "fake";

fn fake_ticket() -> String {
    format!("tkt_{}", TICKET_BODY.repeat(68))
}

/// A core that answers every ask with a grant holding `fake_ticket()`.
fn granting_core() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    std::thread::spawn(move || {
        for conn in listener.incoming() {
            let Ok(mut conn) = conn else { return };
            let mut buf = [0u8; 4096];
            let _ = std::io::Read::read(&mut conn, &mut buf);
            let body = format!(
                "{{\"username\":\"x-access-token\",\"password\":\"{}\",\"expiresAt\":\"2026-12-24T01:11:57Z\"}}",
                fake_ticket()
            );
            let _ = write!(
                conn,
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    format!("http://{addr}")
}

#[test]
fn a_probe_answers_the_lookup_and_prints_no_ticket_where_get_prints_it_to_git() {
    let core = granting_core();
    let host = core.trim_start_matches("http://").to_string();

    let (probe, _s) = helper_op("probe", &core, &host, RELAY);
    let seen = format!(
        "{}{}",
        String::from_utf8_lossy(&probe.stdout),
        String::from_utf8_lossy(&probe.stderr)
    );
    assert!(
        !seen.contains(TICKET_BODY) && !seen.contains("tkt_"),
        "the probe printed the ticket: {seen}"
    );
    for want in [
        "username=x-access-token",
        "password=held",
        "password_expiry_utc=",
        "protocol=https",
    ] {
        assert!(seen.contains(want), "probe lacks {want}: {seen}");
    }

    let (get, _s) = helper_op("get", &core, &host, RELAY);
    let got = String::from_utf8_lossy(&get.stdout);
    assert!(
        got.contains(&format!("password={}", fake_ticket())),
        "git must still receive the password from get: {got}"
    );
}

#[test]
fn a_probe_with_no_answer_says_the_password_is_absent_and_why() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let core = format!("http://{}", listener.local_addr().unwrap());
    let (out, _s) = helper_op("probe", &core, "forge-dev-api.sidcorp.co", RELAY);
    assert_eq!(
        String::from_utf8_lossy(&out.stdout).trim(),
        "password=absent"
    );
    assert!(String::from_utf8_lossy(&out.stderr).contains("REFUSED"));
}

// ISS-2133 c2: `get` answers git's pipe only; a terminal or a redirect to a file is refused by name.
const SHAPE_REFUSAL: &str = "its stdout is";

#[test]
fn a_get_whose_stdout_is_a_regular_file_is_refused_and_writes_nothing() {
    let file = std::env::temp_dir().join(format!("frgc-out-{}", uuid::Uuid::new_v4().simple()));
    let out_file = std::fs::File::create(&file).unwrap();
    let (out, _s) = helper_out(
        "get",
        "http://127.0.0.1:9",
        "example.com",
        "x.git",
        out_file.into(),
    );
    let err = String::from_utf8_lossy(&out.stderr);
    let written = std::fs::read_to_string(&file).unwrap();
    let _ = std::fs::remove_file(&file);
    assert!(
        err.contains("REFUSED") && err.contains("regular file"),
        "{err}"
    );
    assert!(err.contains("probe"), "names the valid shape: {err}");
    assert!(written.is_empty(), "the file got: {written}");
}

#[test]
fn a_get_whose_stdout_is_a_pipe_is_not_refused_for_its_shape() {
    let (out, _s) = helper("http://127.0.0.1:9", "example.com", "x.git");
    let err = String::from_utf8_lossy(&out.stderr);
    assert!(!err.contains(SHAPE_REFUSAL), "{err}");
}

// a pty stdout through util-linux `script`; the child sees a terminal on fd 1
#[cfg(target_os = "linux")]
#[test]
fn a_get_whose_stdout_is_a_terminal_is_refused() {
    let dir = std::env::temp_dir().join(format!("frgc-pty-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    let bin = env!("CARGO_BIN_EXE_forge-runner");
    let cmd = format!("{bin} git-credential get < {}/in", dir.display());
    std::fs::write(
        dir.join("in"),
        "protocol=https\nhost=example.com\npath=x.git\n\n",
    )
    .unwrap();
    let out = Command::new("script")
        .args(["-qec", &cmd, "/dev/null"])
        .env("HOME", &dir)
        .env("FORGE_RUNNER_CONFIG_DIR", &dir)
        .output()
        .expect("util-linux `script` is required for the terminal case");
    let _ = std::fs::remove_dir_all(&dir);
    let seen = String::from_utf8_lossy(&out.stdout);
    assert!(
        seen.contains("REFUSED") && seen.contains("a terminal"),
        "{seen}"
    );
}
