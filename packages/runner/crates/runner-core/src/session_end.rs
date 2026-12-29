//! How a resident master's session ended, read from the session itself when `claude logs` cannot
//! be read (ISS-2284 c92).
//!
//! On 2026-12-29 forge-master-galewshot and forge-master-adminhub-api ended themselves about an
//! hour after their last turn, `claude logs` answered `Couldn't read logs`, and the box recorded
//! only that why they exited was not known. What was there to read: the transcript
//! (`<config dir>/projects/<dir name>/<session id>.jsonl`), whose last timestamped record is the
//! last turn and whose `cost-state` record, written as the session exits, dates the exit
//! (`startTime + totalDuration`); and Claude Code's own background daemon log
//! (`<config dir>/daemon.log`), which says `bg retire <short>: idle-prompt, idle 60m` when it
//! retires an idle background session and `bg settled <short> (done|killed)` once it is gone.

use std::io::{Read as _, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Quiet before a clean exit past which the exit is read as an idle limit where the daemon log
/// does not say so itself. Claude Code 2.1.354's daemon retires a background session idle 60
/// minutes (`bg retire <short>: idle-prompt, idle 60m`, measured on sid-xeon-1 2026-12-29); a
/// little under that, so a sweep that ran a minute early still reads as one.
pub const IDLE_LIMIT_SECS: u64 = 55 * 60;

/// How much of the daemon log is read for a session's last lines: it is written each minute by
/// every background session on the box.
const DAEMON_TAIL: u64 = 512 * 1024;

/// How much of a transcript is read: its exit records are written last.
const TRANSCRIPT_TAIL: u64 = 4 * 1024 * 1024;

/// Which end a session's own records show.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EndKind {
    /// It exited clean after a quiet past the idle limit, or the daemon retired it as idle.
    IdleEnded,
    /// It exited clean within the idle limit of its last turn: stopped, or ended its own turn.
    EndedItself,
    /// Its last record is an API error and it exited after it.
    Errored,
    /// It wrote no exit record after its last turn: a kill, a signal or the memory killer, which
    /// leave nothing behind.
    NoExitRecord,
}

/// What a session's own records say about its end.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionEnd {
    pub kind: EndKind,
    /// Unix seconds of its last timestamped record: the end of its last turn.
    pub last_turn_at: Option<i64>,
    /// Unix seconds its exit record dates its exit at.
    pub ended_at: Option<i64>,
    /// Seconds from the last turn to the exit.
    pub quiet_secs: Option<u64>,
    /// What Claude Code's background daemon said of the session, its own words.
    pub daemon_said: Vec<String>,
    /// The transcript read.
    pub transcript: String,
}

impl std::fmt::Display for SessionEnd {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let how = match self.kind {
            EndKind::IdleEnded => "it ended itself on an idle limit",
            EndKind::EndedItself => "it ended itself",
            EndKind::Errored => "it ended itself after an API error",
            EndKind::NoExitRecord => {
                "it wrote no exit record after its last turn, so it was killed (a signal, the memory killer or a kill)"
            }
        };
        write!(f, "{how}")?;
        if let Some(at) = self.last_turn_at {
            write!(f, "; its last turn ended at unix {at}")?;
        }
        if let Some(at) = self.ended_at {
            write!(f, ", it exited at unix {at}")?;
        }
        if let Some(q) = self.quiet_secs {
            write!(f, " after {q}s quiet")?;
        }
        if !self.daemon_said.is_empty() {
            write!(
                f,
                "; Claude Code's daemon said: {}",
                self.daemon_said.join(" / ")
            )?;
        }
        write!(f, " (read from {})", self.transcript)
    }
}

/// Where Claude Code keeps the transcript of session `session_id` run in `cwd`, under the config
/// directory `claude_dir`.
pub fn transcript_path(claude_dir: &Path, cwd: &Path, session_id: &str) -> PathBuf {
    claude_dir
        .join("projects")
        .join(crate::claude_paths::project_dir_name(cwd))
        .join(format!("{session_id}.jsonl"))
}

fn tail(path: &Path, max: u64) -> Result<String, String> {
    let mut file = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let len = file
        .metadata()
        .map_err(|e| format!("{}: {e}", path.display()))?
        .len();
    let start = len.saturating_sub(max);
    let mut raw = Vec::new();
    file.seek(SeekFrom::Start(start))
        .and_then(|_| file.read_to_end(&mut raw))
        .map_err(|e| format!("{}: {e}", path.display()))?;
    let text = String::from_utf8_lossy(&raw).into_owned();
    // a tail cut mid-line leaves a first line that is not a record
    Ok(if start > 0 {
        text.split_once('\n')
            .map_or(String::new(), |(_, rest)| rest.to_string())
    } else {
        text
    })
}

/// The lines of the daemon log `text` that name the background session `short`: its retire and
/// its settle, in the daemon's own words with the timestamp and `[bg]` dropped.
pub fn daemon_lines(text: &str, short: &str) -> Vec<String> {
    let retire = format!("bg retire {short}:");
    let settled = format!("bg settled {short} ");
    text.lines()
        .filter_map(|l| {
            let at = l.find(&retire).or_else(|| l.find(&settled))?;
            Some(l[at..].trim().to_string())
        })
        .collect()
}

/// How the session whose transcript is at `path` ended, with `daemon_said` the daemon's lines for
/// it. `Err` where the transcript cannot be read or holds no timestamped record.
pub fn read(path: &Path, daemon_said: Vec<String>) -> Result<SessionEnd, String> {
    let text = tail(path, TRANSCRIPT_TAIL)?;
    let mut last_turn_ms: Option<i64> = None;
    let mut last_errored = false;
    let mut exit_ms: Option<i64> = None;
    for line in text.lines() {
        let Ok(row) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if row["type"] == "cost-state" {
            let start = row["startTime"].as_i64();
            let lasted = row["totalDuration"].as_i64();
            exit_ms = start.zip(lasted).map(|(s, d)| s + d);
            continue;
        }
        let Some(at) = row["timestamp"]
            .as_str()
            .and_then(runner_platform::clock::rfc3339_ms)
        else {
            continue;
        };
        if last_turn_ms.is_none_or(|l| at >= l) {
            last_turn_ms = Some(at);
            last_errored = row["type"] == "system"
                && row["subtype"].as_str().is_some_and(|s| s.contains("error"));
        }
        // a record after an exit is a resumed session going on: its exit is a later one
        if exit_ms.is_some_and(|e| e < at) {
            exit_ms = None;
        }
    }
    let Some(last) = last_turn_ms else {
        return Err(format!(
            "{} holds no timestamped record to date a last turn from",
            path.display()
        ));
    };
    let quiet_secs = exit_ms.map(|e| u64::try_from((e - last).max(0) / 1000).unwrap_or(0));
    let daemon_idle = daemon_said
        .iter()
        .any(|l| l.contains("bg retire") && l.contains("idle"));
    let kind = match (exit_ms, quiet_secs) {
        (None, _) => EndKind::NoExitRecord,
        _ if daemon_idle => EndKind::IdleEnded,
        _ if last_errored => EndKind::Errored,
        (Some(_), Some(q)) if q >= IDLE_LIMIT_SECS => EndKind::IdleEnded,
        _ => EndKind::EndedItself,
    };
    Ok(SessionEnd {
        kind,
        last_turn_at: Some(last / 1000),
        ended_at: exit_ms.map(|e| e / 1000),
        quiet_secs,
        daemon_said,
        transcript: path.display().to_string(),
    })
}

/// How the background session `short` (`session_id`, run in `cwd`) ended, read from its
/// transcript and the daemon log under `claude_dir`. A daemon log that cannot be read leaves the
/// transcript to say it alone.
pub fn from_session(
    claude_dir: &Path,
    cwd: &Path,
    session_id: &str,
    short: Option<&str>,
) -> Result<SessionEnd, String> {
    let said = match short {
        Some(s) => tail(&claude_dir.join("daemon.log"), DAEMON_TAIL)
            .map(|t| daemon_lines(&t, s))
            .unwrap_or_default(),
        None => Vec::new(),
    };
    read(&transcript_path(claude_dir, cwd, session_id), said)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(at: &str) -> String {
        format!(
            r#"{{"type":"system","subtype":"turn_duration","timestamp":"{at}","sessionId":"s"}}"#
        )
    }

    fn write(dir: &Path, rows: &[String]) -> PathBuf {
        std::fs::create_dir_all(dir).unwrap();
        let p = dir.join("s.jsonl");
        std::fs::write(&p, rows.join("\n") + "\n").unwrap();
        p
    }

    fn scratch() -> PathBuf {
        std::env::temp_dir().join(format!("forge-session-end-{}", uuid_like()))
    }

    fn uuid_like() -> String {
        format!(
            "{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        )
    }

    // 2026-12-29T14:34:31.607Z, galewshot's last turn; its exit 3608 s later
    const LAST: i64 = 1_798_554_871_607;

    #[test]
    fn a_clean_exit_within_the_idle_limit_is_its_own_end_and_one_with_no_exit_record_a_kill() {
        let dir = scratch();
        let own = write(
            &dir,
            &[
                turn("2026-12-29T14:34:31.607Z"),
                format!(
                    r#"{{"type":"cost-state","startTime":{},"totalDuration":120000}}"#,
                    LAST
                ),
            ],
        );
        let got = read(&own, vec![]).unwrap();
        assert_eq!(got.kind, EndKind::EndedItself);
        assert_eq!(got.quiet_secs, Some(120));

        // an hour's quiet before a clean exit is the idle limit, with no daemon line to say so
        let idle = write(
            &dir,
            &[
                turn("2026-12-29T14:34:31.607Z"),
                format!(
                    r#"{{"type":"cost-state","startTime":{},"totalDuration":3608295}}"#,
                    LAST
                ),
            ],
        );
        let got = read(&idle, vec![]).unwrap();
        assert_eq!((got.kind, got.quiet_secs), (EndKind::IdleEnded, Some(3608)));

        let killed = write(&dir, &[turn("2026-12-29T14:34:31.607Z")]);
        let got = read(&killed, vec![]).unwrap();
        assert_eq!(got.kind, EndKind::NoExitRecord);
        assert_eq!(got.ended_at, None);

        // a resumed session: the earlier exit is followed by more turns and no exit of its own
        let resumed = write(
            &dir,
            &[
                turn("2026-12-29T14:34:31.607Z"),
                format!(
                    r#"{{"type":"cost-state","startTime":{},"totalDuration":5000}}"#,
                    LAST
                ),
                turn("2026-12-29T15:00:00.000Z"),
            ],
        );
        assert_eq!(read(&resumed, vec![]).unwrap().kind, EndKind::NoExitRecord);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_daemon_log_names_the_session_by_its_short_id() {
        let log = "[2026-12-29T15:27:39.888Z] [bg] bg retire 868d04e0: settled, idle 61m\n\
                   [2026-12-29T15:34:39.889Z] [bg] bg retire bbc65476: idle-prompt, idle 60m\n\
                   [2026-12-29T15:34:40.374Z] [bg] bg settled bbc65476 (done)\n\
                   [2026-12-29T15:35:43.960Z] [bg] bg claimed-spare bbc65476 (shell)\n";
        assert_eq!(
            daemon_lines(log, "bbc65476"),
            vec![
                "bg retire bbc65476: idle-prompt, idle 60m".to_string(),
                "bg settled bbc65476 (done)".to_string()
            ]
        );
    }
}
