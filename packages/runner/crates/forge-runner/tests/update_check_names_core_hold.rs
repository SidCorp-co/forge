//! `forge-runner update --check` read through the binary against a manifest core answered with a
//! `hold`: the build core keeps back, its code and what ends it are printed where the operator or
//! master reads the check, not only in core's log (ISS-2385 c2).

use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Command;

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

const HOLD: &str = r#""hold":{"version":"0.18.0-dev.87","code":"RUNNER_SOAK_MISSING","detail":"runner 0.18.0-dev.87 is held from auto-update: it changes packages/runner/crates/forge-runner/src/cmd/judge_login.rs, and runner-v0.18.0-dev.87 has no SOAK asset. Record a soak through one token expiry with zero login failures.","at":"2026-12-30T21:40:00.000Z"}"#;

/// Serves `body` as the manifest to every request until the process ends; returns its URL.
fn serve(body: String) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!(
        "http://{}/api/install/latest.json",
        listener.local_addr().unwrap()
    );
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut s) = stream else { continue };
            let mut buf = [0u8; 4096];
            let _ = s.read(&mut buf);
            let _ = write!(
                s,
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                body.len(),
                body
            );
        }
    });
    url
}

fn check(manifest_version: &str, hold: bool) -> String {
    let root = std::env::temp_dir().join(format!("frup-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(root.join("home")).unwrap();
    let root = Scratch(root);
    let body = format!(
        r#"{{"version":"{manifest_version}","assets":{{}}{}}}"#,
        if hold {
            format!(",{HOLD}")
        } else {
            String::new()
        }
    );
    let config = root.0.join("forge-runner");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(
        config.join("config.toml"),
        format!("[update]\nmanifest_url = \"{}\"\n", serve(body)),
    )
    .unwrap();
    let out = Command::new(env!("CARGO_BIN_EXE_forge-runner"))
        .args(["update", "--check"])
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", root.0.join("home"))
        .env("FORGE_RUNNER_CONFIG_DIR", &config)
        .output()
        .unwrap();
    assert!(out.status.success(), "{out:?}");
    String::from_utf8_lossy(&out.stdout).into_owned()
}

#[test]
fn update_check_names_the_build_core_holds_with_an_older_update_offered() {
    let said = check("999.0.0", true);
    assert!(said.contains("update available"), "{said}");
    assert!(
        said.contains("core serves no newer build: RUNNER_SOAK_MISSING: runner 0.18.0-dev.87 is held from auto-update")
            && said.contains("has no SOAK asset"),
        "update --check did not name core's hold:\n{said}"
    );
}

#[test]
fn update_check_names_the_hold_when_the_box_is_on_the_served_build() {
    let said = check("0.0.1", true);
    assert!(said.contains("up to date"), "{said}");
    assert!(said.contains("RUNNER_SOAK_MISSING"), "{said}");
}

#[test]
fn no_hold_line_where_core_holds_nothing() {
    let said = check("999.0.0", false);
    assert!(!said.contains("core serves no newer build"), "{said}");
}
