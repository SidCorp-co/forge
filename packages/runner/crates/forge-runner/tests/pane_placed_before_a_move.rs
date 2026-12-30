//! A pane placed before a daemon start that keys its checkout credential by the project's id keeps
//! answering on the path it was handed, and so does a subagent inheriting its environment (ISS-2386).
//! On sid-xeon-1, 2026-12-30, the dev.87 start moved 28 credentials from `master/<slug>/` to
//! `checkout/<id>/`, and every live master's `forge-runner api` failed on its `$FORGE_BORROW_FROM`;
//! a later sweep removed the links put back by hand. The pane here is a live process carrying the
//! environment `terminal::pane_env_in` builds, and the sweep is the one the daemon runs.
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

/// A core that answers 200 to the checkout credential and 401 to anything else, logging each bearer.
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

/// A box whose `forge` checkout credential still sits under its slug, as a runner before ISS-2369 left it.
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

/// `forge-runner api <route>` from the pane, and from a subagent's shell the pane started.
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
