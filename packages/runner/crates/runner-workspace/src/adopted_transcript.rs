//! When an adopted Claude Code session last wrote its transcript (ISS-2384): the box's only sign
//! of a session working without drawing. tmux's `window_activity` moves only when the screen
//! prints, so a session silent for half an hour inside one tool call or a foreground subagent read
//! idle by it while its transcript kept growing.
//!
//! The pane's own process tree names the session: the Claude Code process in it keeps
//! `<config>/sessions/<pid>.json` (`sessionId`, `cwd`, `procStart`), its config directory being its
//! own `CLAUDE_CONFIG_DIR`, else the box's. Never the newest transcript of the pane's folder: two
//! sessions in one checkout (a master and an ops session in `forge-core`, measured 2026-12-31) would
//! lend one's activity to the other.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use runner_core::claude_paths::project_dir_name;

/// How deep below the pane's process a Claude Code process is looked for: the pane runs it
/// directly, or under a shell or a wrapper or two.
const DEPTH: usize = 4;

/// Where a pane's process tree and Claude Code's files are read from.
#[derive(Debug, Clone)]
pub struct Seat {
    /// `/proc`, or a test's stand-in for it.
    pub proc_root: PathBuf,
    /// The box's Claude Code config directory, taken where the session names none of its own.
    pub claude_dir: Option<PathBuf>,
}

impl Seat {
    pub fn system() -> Self {
        Self {
            proc_root: PathBuf::from("/proc"),
            claude_dir: crate::plugin_sync::claude_config_dir(),
        }
    }

    /// When the session running under `pane_pid` last wrote its transcript or one of its
    /// subagents' (unix ms), or `None` where no Claude Code session record names a process there.
    pub fn last_written_ms(&self, pane_pid: u32) -> Option<i64> {
        let (config, record) = self.session_under(pane_pid)?;
        transcripts(&config, &record)
            .iter()
            .filter_map(|p| modified_ms(p))
            .max()
    }

    /// The first process at or below `pane_pid` (breadth first) whose session record is its own.
    fn session_under(&self, pane_pid: u32) -> Option<(PathBuf, Record)> {
        let mut queue = VecDeque::from([(pane_pid, 0usize)]);
        let mut seen = std::collections::BTreeSet::new();
        while let Some((pid, depth)) = queue.pop_front() {
            if !seen.insert(pid) {
                continue;
            }
            if let Some(found) = self.record_of(pid) {
                return Some(found);
            }
            if depth < DEPTH {
                queue.extend(self.children(pid).into_iter().map(|c| (c, depth + 1)));
            }
        }
        None
    }

    fn record_of(&self, pid: u32) -> Option<(PathBuf, Record)> {
        let config = self.config_dir_of(pid)?;
        let raw = std::fs::read(config.join("sessions").join(format!("{pid}.json"))).ok()?;
        let raw: serde_json::Value = serde_json::from_slice(&raw).ok()?;
        let record = Record {
            session_id: raw.get("sessionId")?.as_str()?.to_string(),
            cwd: raw.get("cwd").and_then(|c| c.as_str()).map(PathBuf::from),
        };
        // a record left by an earlier process that held this pid is not this one's
        let started = raw.get("procStart").and_then(|s| s.as_str());
        if started.is_some_and(|want| self.start_of(pid).as_deref() != Some(want)) {
            return None;
        }
        Some((config, record))
    }

    fn config_dir_of(&self, pid: u32) -> Option<PathBuf> {
        let environ = std::fs::read(self.proc_root.join(pid.to_string()).join("environ")).ok();
        let own = environ.as_deref().and_then(|raw| {
            raw.split(|b| *b == 0).find_map(|kv| {
                let v = kv.strip_prefix(b"CLAUDE_CONFIG_DIR=")?;
                (!v.is_empty()).then(|| PathBuf::from(String::from_utf8_lossy(v).into_owned()))
            })
        });
        own.or_else(|| self.claude_dir.clone())
    }

    fn start_of(&self, pid: u32) -> Option<String> {
        let stat =
            std::fs::read_to_string(self.proc_root.join(pid.to_string()).join("stat")).ok()?;
        stat.rsplit_once(')')
            .and_then(|(_, rest)| rest.split_whitespace().nth(19))
            .map(str::to_string)
    }

    /// Every thread's children: a child is listed under the thread that forked it.
    fn children(&self, pid: u32) -> Vec<u32> {
        let tasks = self.proc_root.join(pid.to_string()).join("task");
        std::fs::read_dir(tasks)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|t| std::fs::read_to_string(t.path().join("children")).ok())
            .flat_map(|s| {
                s.split_whitespace()
                    .filter_map(|c| c.parse().ok())
                    .collect::<Vec<u32>>()
            })
            .collect()
    }
}

#[derive(Debug, Clone)]
struct Record {
    session_id: String,
    cwd: Option<PathBuf>,
}

/// The session's transcript and its subagents', under the folder its working directory names
/// first, then under every other project folder holding its id: Claude Code can keep one session
/// under two folders (where it started and where it moved, ISS-2094).
fn transcripts(config: &Path, rec: &Record) -> Vec<PathBuf> {
    let projects = config.join("projects");
    let mut folders: Vec<PathBuf> = rec
        .cwd
        .iter()
        .map(|cwd| projects.join(project_dir_name(cwd)))
        .collect();
    for dir in std::fs::read_dir(&projects).into_iter().flatten().flatten() {
        let p = dir.path();
        if !folders.contains(&p) {
            folders.push(p);
        }
    }
    let file = format!("{}.jsonl", rec.session_id);
    let mut found = Vec::new();
    for folder in folders {
        let main = folder.join(&file);
        if main.is_file() {
            found.push(main);
        }
        let subagents = folder.join(&rec.session_id).join("subagents");
        for f in std::fs::read_dir(subagents).into_iter().flatten().flatten() {
            let p = f.path();
            if p.extension().is_some_and(|x| x == "jsonl") {
                found.push(p);
            }
        }
    }
    found
}

fn modified_ms(path: &Path) -> Option<i64> {
    let at = std::fs::metadata(path).ok()?.modified().ok()?;
    i64::try_from(at.duration_since(UNIX_EPOCH).ok()?.as_millis()).ok()
}

#[cfg(test)]
mod tests;
