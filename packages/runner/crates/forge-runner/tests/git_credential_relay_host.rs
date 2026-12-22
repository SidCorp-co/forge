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
    let mut child = Command::new(env!("CARGO_BIN_EXE_forge-runner"))
        .args(["git-credential", "get"])
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", &dir)
        .env("FORGE_RUNNER_CONFIG_DIR", &dir)
        .env("FORGE_RUNNER_CRED_STORE", "file")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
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
    let mock = std::thread::spawn(move || {
        let (mut conn, _) = listener.accept().unwrap();
        let mut buf = [0u8; 4096];
        let n = std::io::Read::read(&mut conn, &mut buf).unwrap();
        let _ = conn.write_all(
            b"HTTP/1.1 403 Forbidden\r\ncontent-type: application/json\r\ncontent-length: 20\r\nconnection: close\r\n\r\n{\"message\":\"no bind\"}",
        );
        String::from_utf8_lossy(&buf[..n]).to_string()
    });
    let (out, _s) = helper(&format!("http://{addr}"), &addr.to_string(), RELAY);
    assert!(!String::from_utf8_lossy(&out.stderr).contains("REFUSED"));
    let seen = mock.join().unwrap();
    assert!(
        seen.starts_with("POST /api/devices/me/git-credential"),
        "{seen}"
    );
}
