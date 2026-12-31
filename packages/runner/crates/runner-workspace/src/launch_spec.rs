//! How a managed session is started again (ISS-2408): read off `/proc` while it runs. Nothing that
//! looks like a secret is stored: an argument that does is refused by its position, never printed,
//! and only environment names holding a path are kept.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::adopted_transcript::Seat;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LaunchSpec {
    pub socket: String,
    pub session: String,
    pub cwd: String,
    pub argv: Vec<String>,
    pub env: Vec<(String, String)>,
    pub resume_id: String,
}

const SECRET_NAMES: [&str; 5] = ["key", "token", "secret", "password", "credential"];
const SECRET_VALUES: [&str; 6] = ["sk-", "forge_pat_", "ghp_", "github_pat_", "xox", "eyJ"];
const PATH_SUFFIXES: [&str; 5] = ["_DIR", "_HOME", "_PATH", "_FILE", "_CONFIG"];

fn named_secret(name: &str) -> bool {
    let n = name.to_lowercase();
    SECRET_NAMES.iter().any(|s| n.contains(s))
}

fn why_not_stored(word: &str) -> Option<&'static str> {
    if word.starts_with('-') && named_secret(word.split('=').next().unwrap_or_default()) {
        return Some("names a secret");
    }
    let value = word.split_once('=').map_or(word, |(_, v)| v);
    if SECRET_VALUES.iter().any(|p| value.starts_with(p)) {
        return Some("reads as a secret");
    }
    if value.starts_with('{') || word.chars().any(char::is_whitespace) {
        return Some("is free text or inline JSON, which a restart would send again");
    }
    None
}

fn kept(name: &str, value: &str) -> bool {
    !matches!(name, "HOME" | "PATH")
        && PATH_SUFFIXES.iter().any(|s| name.ends_with(s))
        && !named_secret(name)
        && value.starts_with('/')
        && !value.contains(':')
}

fn nul_words(path: &Path) -> Result<Vec<String>, String> {
    let raw = std::fs::read(path).map_err(|e| format!("{} was not read: {e}", path.display()))?;
    Ok(raw
        .split(|b| *b == 0)
        .filter(|w| !w.is_empty())
        .map(|w| String::from_utf8_lossy(w).into_owned())
        .collect())
}

/// The program as an absolute path, looked up on the session's own `PATH`: a restart after a reboot
/// runs under the box's, which may not hold it.
fn program(argv0: &str, path: Option<&str>) -> String {
    if argv0.contains('/') {
        return argv0.to_string();
    }
    path.into_iter()
        .flat_map(|p| p.split(':'))
        .map(|dir| Path::new(dir).join(argv0))
        .find(|p| p.is_file())
        .map_or_else(|| argv0.to_string(), |p| p.to_string_lossy().into_owned())
}

pub fn capture(
    seat: &Seat,
    pane_pid: u32,
    socket: &str,
    session: &str,
) -> Result<LaunchSpec, String> {
    let (pid, resume_id) = seat.session_of(pane_pid).ok_or_else(|| {
        format!("no Claude Code session record stands under pane process {pane_pid}")
    })?;
    let proc = seat.proc_root.join(pid.to_string());
    let mut argv = nul_words(&proc.join("cmdline"))?;
    let environ = nul_words(&proc.join("environ"))?;
    let vars: Vec<(&str, &str)> = environ.iter().filter_map(|kv| kv.split_once('=')).collect();
    if let Some((at, why)) = argv
        .iter()
        .enumerate()
        .skip(1)
        .find_map(|(i, w)| why_not_stored(w).map(|why| (i, why)))
    {
        return Err(format!(
            "argument {at} of the session's command line {why}, so its launch is not stored"
        ));
    }
    let first = argv
        .first_mut()
        .ok_or_else(|| format!("process {pid} shows no command line"))?;
    *first = program(
        first,
        vars.iter().find(|(n, _)| *n == "PATH").map(|(_, v)| *v),
    );
    let cwd = std::fs::read_link(proc.join("cwd"))
        .map_err(|e| format!("the working directory of process {pid} was not read: {e}"))?;
    let mut env: Vec<(String, String)> = vars
        .iter()
        .filter(|(n, v)| kept(n, v))
        .map(|(n, v)| ((*n).to_string(), (*v).to_string()))
        .collect();
    env.sort();
    Ok(LaunchSpec {
        socket: socket.to_string(),
        session: session.to_string(),
        cwd: cwd.to_string_lossy().into_owned(),
        argv,
        env,
        resume_id,
    })
}

impl LaunchSpec {
    /// The command line that continues the stored conversation, its channels and flags kept.
    pub fn resume_argv(&self) -> Vec<String> {
        let mut out = Vec::new();
        let mut words = self.argv.iter().peekable();
        while let Some(w) = words.next() {
            match w.as_str() {
                "--resume" | "-r" | "--session-id" => {
                    words.next_if(|n| !n.starts_with('-'));
                }
                "--continue" | "-c" | "--fork-session" => {}
                _ if w.starts_with("--resume=") || w.starts_with("--session-id=") => {}
                _ => out.push(w.clone()),
            }
        }
        out.extend(["--resume".to_string(), self.resume_id.clone()]);
        out
    }

    pub fn describe(&self) -> String {
        let env: Vec<String> = self.env.iter().map(|(n, v)| format!("{n}={v}")).collect();
        format!(
            "  socket:  {}\n  session: {}\n  cwd:     {}\n  command: {}\n  env:     {}\n",
            self.socket,
            self.session,
            self.cwd,
            self.resume_argv().join(" "),
            if env.is_empty() {
                "none".into()
            } else {
                env.join(" ")
            }
        )
    }
}

#[cfg(test)]
mod tests;
