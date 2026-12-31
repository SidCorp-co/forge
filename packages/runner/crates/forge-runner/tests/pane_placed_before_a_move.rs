//! A pane placed before a daemon start that keys its checkout credential by id keeps its path, as
//! its subagent does (ISS-2386: dev.87 on sid-xeon-1 stranded every live master, 2026-12-30).
#![cfg(unix)]

use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output};
use std::sync::{Arc, Mutex};

use runner_workspace::checkout_key::follow_renames;
use runner_workspace::mcp::config::{
    cli_borrow_path_in, legacy_cli_borrow_path_in, CLI_BORROW_VAR,
};

const FORGE_ID: &str = "d1bb4907-0000-4000-8000-0000000023a6";
const CHECKOUT: &str = "forge_pat_checkout_forge";

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Pane(Child);

impl Drop for Pane {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn stand_in_core() -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&seen);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { return };
            let mut head = Vec::new();
            let mut byte = [0u8; 1];
            while !head.ends_with(b"\r\n\r\n") && stream.read(&mut byte).unwrap_or(0) == 1 {
                head.push(byte[0]);
            }
            let head = String::from_utf8_lossy(&head).to_lowercase();
            let bearer = head
                .lines()
                .find_map(|l| l.strip_prefix("authorization: bearer "))
                .unwrap_or("")
                .trim()
                .to_string();
            let (status, body) = if bearer == CHECKOUT {
                ("200 OK", r#"{"id":"ok"}"#)
            } else {
                ("401 Unauthorized", r#"{"code":"UNAUTHORIZED"}"#)
            };
            log.lock().unwrap().push(bearer);
            let _ = write!(
                stream,
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    (url, seen)
}

fn write(path: &Path, body: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, body).unwrap();
}

fn a_box(core: &str) -> (Scratch, PathBuf) {
    let root = std::env::temp_dir().join(format!("frmv-{}", uuid::Uuid::new_v4().simple()));
    let daemon = root.join("xdg/forge-runner");
    std::fs::create_dir_all(root.join("forge")).unwrap();
    std::fs::create_dir_all(root.join("home")).unwrap();
    write(
        &daemon.join("config.toml"),
        &format!(
            "core_url = \"{core}\"\n\n[bindings.forge]\nrepo_path = \"{}\"\nproject_id = \"{FORGE_ID}\"\n",
            root.join("forge").display()
        ),
    );
    write(
        &legacy_cli_borrow_path_in(&daemon, "forge"),
        &format!(r#"{{"url":"{core}","token":"{CHECKOUT}"}}"#),
    );
    (Scratch(root), daemon)
}

fn in_pane_env(cmd: &mut Command, root: &Path, env: &[(String, String)]) {
    cmd.env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", root.join("home"))
        .env("FORGE_RUNNER_CONFIG_DIR", root.join("home/runner-config"))
        .env("FORGE_RUNNER_CRED_STORE", "file")
        .envs(env.iter().filter(|(k, _)| k != "PATH").cloned())
        .current_dir(root);
}

fn calls(root: &Path, env: &[(String, String)], route: &str) -> [Output; 2] {
    let bin = env!("CARGO_BIN_EXE_forge-runner");
    let mut pane = Command::new(bin);
    pane.args(["api", route]);
    in_pane_env(&mut pane, root, env);
    let mut subagent = Command::new("sh");
    subagent.args([
        "-c",
        "exec sh -c '\"$0\" api \"$1\"' \"$0\" \"$1\"",
        bin,
        route,
    ]);
    in_pane_env(&mut subagent, root, env);
    [pane.output().unwrap(), subagent.output().unwrap()]
}

#[test]
fn a_pane_and_its_subagent_keep_their_path_across_the_move_and_are_told_where_it_went_once_it_is_gone(
) {
    let (core, seen) = stand_in_core();
    let (root, daemon) = a_box(&core);
    let (env, _) = runner_workspace::terminal::pane_env_in(FORGE_ID, "forge", Some(&daemon));
    let old = legacy_cli_borrow_path_in(&daemon, "forge");
    let moved = cli_borrow_path_in(&daemon, FORGE_ID);
    assert!(
        env.contains(&(CLI_BORROW_VAR.to_string(), old.display().to_string())),
        "the pane was not handed the slug path: {env:?}"
    );
    let mut sleeper = Command::new("sleep");
    sleeper.arg("120");
    in_pane_env(&mut sleeper, &root.0, &env);
    let pane = Pane(sleeper.spawn().unwrap());

    let start = follow_renames(&daemon, &[(FORGE_ID, "forge")]);
    let next = follow_renames(&daemon, &[(FORGE_ID, "forge")]);
    assert!(
        moved.is_file(),
        "the daemon start did not key the credential by id: {start:?}"
    );

    let route = format!("projects/{FORGE_ID}/issues");
    for (who, out) in ["the pane", "its subagent"]
        .iter()
        .zip(calls(&root.0, &env, &route))
    {
        assert!(
            out.status.success(),
            "{who}'s call on its handed path failed after the move and a second sweep: {}\nstart: {start:?}\nnext: {next:?}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
    assert_eq!(
        *seen.lock().unwrap(),
        vec![CHECKOUT.to_string(), CHECKOUT.to_string()],
        "a call went out on another credential"
    );

    drop(pane);
    let ended = follow_renames(&daemon, &[(FORGE_ID, "forge")]);
    if cfg!(target_os = "linux") {
        assert!(
            std::fs::symlink_metadata(&old).is_err(),
            "the link outlived the pane it served: {ended:?}"
        );
    } else {
        std::fs::remove_file(&old).unwrap();
    }
    for (who, out) in ["the pane", "its subagent"]
        .iter()
        .zip(calls(&root.0, &env, &route))
    {
        let err = String::from_utf8_lossy(&out.stderr);
        assert!(!out.status.success(), "{who}: {err}");
        for want in [
            "CHECKOUT_CREDENTIAL_MOVED",
            &moved.display().to_string(),
            "forge-runner master kill forge",
        ] {
            assert!(err.contains(want), "{who}'s refusal names no {want}: {err}");
        }
        assert!(
            !err.contains(CHECKOUT),
            "{who}'s refusal printed the token: {err}"
        );
    }
    assert_eq!(seen.lock().unwrap().len(), 2, "a refused call reached core");
}

/// The environment Claude Code gives a session started in `checkout` with `env`: the `env` block of
/// the checkout's local settings applied over it, as it applies it to the session's tools and hooks.
fn as_claude_code_applies(checkout: &Path, env: &[(String, String)]) -> Vec<(String, String)> {
    let mut out = env.to_vec();
    let text = std::fs::read_to_string(checkout.join(".claude/settings.local.json")).unwrap();
    let settings: serde_json::Value = serde_json::from_str(&text).unwrap();
    for (k, v) in settings["env"].as_object().into_iter().flatten() {
        out.retain(|(had, _)| had != k);
        out.push((k.clone(), v.as_str().unwrap().to_string()));
    }
    out
}

/// ISS-2405 c1 (FB-1842): agenfold's checkout pinned the old slug path in its own settings, which
/// Claude Code applies over the path the runner hands, so a release job started two hours after
/// the move called with a removed file. The runner settles the pin before the session starts.
#[test]
fn a_session_started_after_the_move_reaches_its_project_through_a_checkout_pinning_the_old_path() {
    let (core, seen) = stand_in_core();
    let (root, daemon) = a_box(&core);
    let old = legacy_cli_borrow_path_in(&daemon, "forge");
    let checkout = root.0.join("forge");
    write(
        &checkout.join(".claude/settings.local.json"),
        &serde_json::json!({
            "env": { CLI_BORROW_VAR: old, "OTHER": "kept" },
            "permissions": { "allow": ["Bash(ls:*)"] },
        })
        .to_string(),
    );
    follow_renames(&daemon, &[(FORGE_ID, "forge")]);
    let _ = std::fs::remove_file(&old);
    let (env, _) = runner_workspace::terminal::pane_env_in(FORGE_ID, "forge", Some(&daemon));
    let handed = cli_borrow_path_in(&daemon, FORGE_ID);
    assert!(env.contains(&(CLI_BORROW_VAR.to_string(), handed.display().to_string())));

    let settled = runner_workspace::checkout_key_pin::settle(&checkout, Some(&handed));
    let said = settled.said.clone().unwrap_or_default();
    assert!(
        said.contains(&old.display().to_string()) && said.contains(&handed.display().to_string()),
        "the correction is not said: {settled:?}"
    );
    let session = as_claude_code_applies(&checkout, &env);
    let route = format!("projects/{FORGE_ID}/issues");
    for (who, out) in ["the session", "its subagent"]
        .iter()
        .zip(calls(&root.0, &session, &route))
    {
        assert!(
            out.status.success(),
            "{who}'s call failed through the checkout's pin: {}\n{settled:?}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
    assert_eq!(seen.lock().unwrap().len(), 2);
    let kept: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(checkout.join(".claude/settings.local.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(kept["env"]["OTHER"], "kept");
    assert_eq!(kept["permissions"]["allow"][0], "Bash(ls:*)");
}
