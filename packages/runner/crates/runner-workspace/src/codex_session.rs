//! Reads a registered Codex session's own files (ISS-2414): the id its wrapper keeps, the rollout
//! Codex writes under `$CODEX_HOME/sessions/**/rollout-*-<id>.jsonl`, and the wrapper's markdown
//! log of who called it. Nothing here writes to any of them or runs the session.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// The one-line summary core keeps (`REGISTERED_AGENT_SUMMARY_MAX`).
pub const SUMMARY_CHARS: usize = 200;
const REASON_CHARS: usize = 300;
const FIRST_WINDOW: u64 = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Where<'a> {
    pub session_id_file: &'a Path,
    pub caller_log: Option<&'a Path>,
    pub codex_home: &'a Path,
    /// A transcript found at an earlier look, tried before the sessions folder is walked.
    pub known_transcript: Option<&'a Path>,
    pub stale_after_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Turn {
    pub at_ms: i64,
    pub by: Option<String>,
    pub summary: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Seen {
    pub state: &'static str,
    pub reason: Option<String>,
    pub session_id: Option<String>,
    pub transcript: Option<PathBuf>,
    pub last_turn: Option<Turn>,
}

fn gone(reason: String, session_id: Option<String>) -> Seen {
    Seen {
        state: "gone",
        reason: Some(clip(&reason, REASON_CHARS)),
        session_id,
        transcript: None,
        last_turn: None,
    }
}

pub fn clip(text: &str, max: usize) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= max {
        return line;
    }
    let mut cut: String = line.chars().take(max - 1).collect();
    cut.push('…');
    cut
}

/// The first line that says something, with markdown's heading and emphasis marks taken off.
pub fn summary_of(message: &str) -> Option<String> {
    let line = message
        .lines()
        .map(|l| {
            l.trim()
                .trim_start_matches('#')
                .replace("**", "")
                .replace('`', "")
        })
        .map(|l| l.trim().to_string())
        .find(|l| !l.is_empty())?;
    Some(clip(&line, SUMMARY_CHARS))
}

pub fn observe(at: &Where<'_>, now_ms: i64) -> Seen {
    let sid = match std::fs::read_to_string(at.session_id_file) {
        Ok(s) if !s.trim().is_empty() => s.trim().to_string(),
        Ok(_) => {
            return gone(
                format!(
                    "its session id file {} is empty",
                    at.session_id_file.display()
                ),
                None,
            )
        }
        Err(e) => {
            return gone(
                format!(
                    "its session id file {} cannot be read ({})",
                    at.session_id_file.display(),
                    e.kind()
                ),
                None,
            )
        }
    };
    let Some(transcript) = at
        .known_transcript
        .filter(|p| is_rollout_of(p, &sid) && p.is_file())
        .map(Path::to_path_buf)
        .or_else(|| find_rollout(&at.codex_home.join("sessions"), &sid))
    else {
        return gone(
            format!(
                "no transcript of session {sid} under {}",
                at.codex_home.join("sessions").display()
            ),
            Some(sid),
        );
    };
    let turn = last_turn_event(&transcript);
    let calls = at.caller_log.map(read_calls).unwrap_or_default();
    let by = calls.caller.clone();
    let (mut state, mut reason, mut last_turn) = match turn {
        Some(TurnEvent::Started { at_ms }) => (
            "working",
            None,
            Some(Turn {
                at_ms,
                by,
                summary: None,
            }),
        ),
        Some(TurnEvent::Completed { at_ms, message }) => (
            "idle",
            None,
            Some(Turn {
                at_ms,
                by,
                summary: message.as_deref().and_then(summary_of),
            }),
        ),
        Some(TurnEvent::Aborted { at_ms, why }) => (
            "failed",
            Some(format!("its last turn was aborted ({why})")),
            Some(Turn {
                at_ms,
                by,
                summary: None,
            }),
        ),
        None => ("idle", None, None),
    };
    let turn_at = last_turn.as_ref().map_or(0, |t| t.at_ms);
    if let Some((failed_at, said)) = calls.failed.filter(|(t, _)| *t >= turn_at) {
        state = "failed";
        reason = Some(format!("the wrapper's last call failed: {said}"));
        last_turn = Some(Turn {
            at_ms: failed_at,
            by: calls.caller.clone(),
            summary: None,
        });
    }
    if state == "working" {
        let moved = modified_ms(&transcript).unwrap_or(turn_at);
        let quiet = now_ms - moved;
        if quiet >= at.stale_after_ms {
            state = "stale";
            reason = Some(format!(
                "its turn started at {} and its transcript has not moved for {} min",
                iso_of(turn_at),
                quiet / 60_000
            ));
        }
    }
    Seen {
        state,
        reason: reason.map(|r| clip(&r, REASON_CHARS)),
        session_id: Some(sid),
        transcript: Some(transcript),
        last_turn,
    }
}

fn is_rollout_of(path: &Path, sid: &str) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.starts_with("rollout-") && n.ends_with(&format!("-{sid}.jsonl")))
}

/// Codex files a rollout by day, `sessions/YYYY/MM/DD/`; the newest days are looked at first.
pub fn find_rollout(dir: &Path, sid: &str) -> Option<PathBuf> {
    let mut entries: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .collect();
    entries.sort();
    entries.reverse();
    for path in &entries {
        if path.is_file() && is_rollout_of(path, sid) {
            return Some(path.clone());
        }
    }
    entries
        .iter()
        .filter(|p| p.is_dir())
        .find_map(|p| find_rollout(p, sid))
}

fn modified_ms(path: &Path) -> Option<i64> {
    let at = std::fs::metadata(path).ok()?.modified().ok()?;
    let ms = at.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
    i64::try_from(ms).ok()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TurnEvent {
    Started { at_ms: i64 },
    Completed { at_ms: i64, message: Option<String> },
    Aborted { at_ms: i64, why: String },
}

fn turn_event_of(line: &str) -> Option<TurnEvent> {
    if !(line.contains("task_started")
        || line.contains("task_complete")
        || line.contains("turn_aborted"))
    {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    if v.get("type")?.as_str()? != "event_msg" {
        return None;
    }
    let p = v.get("payload")?;
    let secs = |k: &str| {
        p.get(k)
            .and_then(serde_json::Value::as_i64)
            .map(|s| s * 1000)
    };
    match p.get("type")?.as_str()? {
        "task_started" => Some(TurnEvent::Started {
            at_ms: secs("started_at")?,
        }),
        "task_complete" => Some(TurnEvent::Completed {
            at_ms: secs("completed_at")?,
            message: p
                .get("last_agent_message")
                .and_then(serde_json::Value::as_str)
                .map(str::to_string),
        }),
        "turn_aborted" => Some(TurnEvent::Aborted {
            at_ms: secs("completed_at")?,
            why: p
                .get("reason")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("no reason given")
                .to_string(),
        }),
        _ => None,
    }
}

/// The lines of the file's last `window` bytes, the first dropped where it may be cut.
fn tail_lines(path: &Path, window: u64) -> Option<(Vec<String>, bool)> {
    let mut f = File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    let from = len.saturating_sub(window);
    f.seek(SeekFrom::Start(from)).ok()?;
    let mut bytes = Vec::new();
    f.read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    if from > 0 && !lines.is_empty() {
        lines.remove(0);
    }
    Some((lines, from == 0))
}

/// The rollout's last turn event, read from its end: a long file is never read whole unless no
/// turn event stands in a window nearer the end.
pub fn last_turn_event(path: &Path) -> Option<TurnEvent> {
    let mut window = FIRST_WINDOW;
    loop {
        let (lines, whole) = tail_lines(path, window)?;
        if let Some(e) = lines.iter().rev().find_map(|l| turn_event_of(l)) {
            return Some(e);
        }
        if whole {
            return None;
        }
        window *= 4;
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Calls {
    /// The last heading the session itself did not write.
    pub caller: Option<String>,
    /// Where the log's last entry is a failure: when, and its first line.
    pub failed: Option<(i64, String)>,
}

/// `### 2026-12-31 20:28:02Z — who`; the session's own headings are its program's name, alone or
/// followed by a word (`codex`, `codex (error)`, `codex-qa`), and one ending `(error)` is a failed call.
pub fn read_calls(path: &Path) -> Calls {
    let Some((lines, _)) = tail_lines(path, FIRST_WINDOW) else {
        return Calls::default();
    };
    let mut calls = Calls::default();
    let mut last: Option<(i64, String, usize)> = None;
    for (i, line) in lines.iter().enumerate() {
        let Some((at_ms, who)) = heading_of(line) else {
            continue;
        };
        if !who.starts_with("codex") {
            calls.caller = Some(clip(&who, 100));
        }
        last = Some((at_ms, who, i));
    }
    if let Some((at_ms, who, i)) = last {
        if who.ends_with("(error)") {
            let said = lines[i + 1..]
                .iter()
                .map(|l| l.trim().trim_matches('_'))
                .find(|l| !l.is_empty())
                .unwrap_or("no reason given");
            calls.failed = Some((at_ms, clip(said, 200)));
        }
    }
    calls
}

fn heading_of(line: &str) -> Option<(i64, String)> {
    let rest = line.strip_prefix("### ")?;
    let (stamp, who) = rest.split_once(" — ")?;
    Some((ms_of(stamp)?, who.trim().to_string()))
}

/// `YYYY-MM-DD HH:MM:SSZ` in UTC, as unix milliseconds.
fn ms_of(stamp: &str) -> Option<i64> {
    if stamp.len() != 20 || stamp.as_bytes()[10] != b' ' {
        return None;
    }
    runner_platform::clock::rfc3339_ms(&stamp.replacen(' ', "T", 1))
}

/// Unix milliseconds as `YYYY-MM-DDTHH:MM:SSZ`.
pub fn iso_of(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

#[cfg(test)]
#[path = "codex_session_tests.rs"]
mod tests;
