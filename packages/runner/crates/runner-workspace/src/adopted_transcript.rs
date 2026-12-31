use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use runner_core::claude_paths::project_dir_name;

const MAX_DEPTH_BELOW_PANE: usize = 4;

#[derive(Debug, Clone)]
pub struct Seat {
    pub proc_root: PathBuf,
    pub claude_dir: Option<PathBuf>,
}

impl Seat {
    pub fn system() -> Self {
        Self {
            proc_root: PathBuf::from("/proc"),
            claude_dir: crate::plugin_sync::claude_config_dir(),
        }
    }

    pub fn last_written_ms(&self, pane_pid: u32) -> Option<i64> {
        // by the pane's own session record, never its folder's newest transcript: two sessions in one checkout would lend one's activity to the other
        let (config, record) = self.first_own_session_breadth_first(pane_pid)?;
        transcripts_and_subagents(&config, &record)
            .iter()
            .filter_map(|p| modified_ms(p))
            .max()
    }

    pub fn session_of(&self, pane_pid: u32) -> Option<(u32, String)> {
        self.first_own_session_breadth_first(pane_pid)
            .map(|(_, r)| (r.pid, r.session_id))
    }

    fn first_own_session_breadth_first(&self, pane_pid: u32) -> Option<(PathBuf, Record)> {
        let mut queue = VecDeque::from([(pane_pid, 0usize)]);
        let mut seen = std::collections::BTreeSet::new();
        while let Some((pid, depth)) = queue.pop_front() {
            if !seen.insert(pid) {
                continue;
            }
            if let Some(found) = self.record_of(pid) {
                return Some(found);
            }
            if depth < MAX_DEPTH_BELOW_PANE {
                queue.extend(
                    self.children_of_every_thread(pid)
                        .into_iter()
                        .map(|c| (c, depth + 1)),
                );
            }
        }
        None
    }

    fn record_of(&self, pid: u32) -> Option<(PathBuf, Record)> {
        let config = self.config_dir_of(pid)?;
        let raw = std::fs::read(config.join("sessions").join(format!("{pid}.json"))).ok()?;
        let raw: serde_json::Value = serde_json::from_slice(&raw).ok()?;
        let record = Record {
            pid,
            session_id: raw.get("sessionId")?.as_str()?.to_string(),
            cwd: raw.get("cwd").and_then(|c| c.as_str()).map(PathBuf::from),
        };
        let left_by_earlier_holder_of_pid = raw
            .get("procStart")
            .and_then(|s| s.as_str())
            .is_some_and(|want| self.start_of(pid).as_deref() != Some(want));
        if left_by_earlier_holder_of_pid {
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

    fn children_of_every_thread(&self, pid: u32) -> Vec<u32> {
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
    pid: u32,
    session_id: String,
    cwd: Option<PathBuf>,
}

// every project folder, its cwd's first: Claude Code can keep one session under where it started and where it moved (ISS-2094)
fn transcripts_and_subagents(config: &Path, rec: &Record) -> Vec<PathBuf> {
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
