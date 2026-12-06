//! When a scope builder hands its scope to a fresh one (ISS-1637).
//!
//! A builder lives while work in its scope keeps coming. It hands over, with a summary, in two
//! cases and no other: it has sat idle past the prompt cache's life and new scope work arrives (the
//! resumed turn would re-read its whole context uncached, so a fresh builder with a summary costs
//! less), or its context has passed half of its window (quality falls well before the window
//! fills). Claude Code's own auto-compact stays the backstop. The threshold is a fraction of the
//! builder's window and never a token count, so a larger window moves it.

use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

/// How long the prompt cache holds a conversation: a turn after it re-reads everything uncached.
pub const CACHE_WINDOW_MS: i64 = 55 * 60 * 1000;

/// The window a builder is read against where its model's is not named.
pub const DEFAULT_WINDOW: u64 = 200_000;

/// How much of a transcript's end is read for its last usage record.
const TAIL_BYTES: u64 = 512 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Handover {
    /// The builder takes the new work: resume it.
    Keep,
    /// Idle past the cache window, and new scope work has arrived.
    Idle { idle_ms: i64 },
    /// Context past half of its window.
    Context { used: u64, window: u64 },
}

/// What to do with new scope work for a builder idle for `idle_ms` that holds `used` tokens of
/// `window`. An unread figure says nothing: it never forces a hand-over.
pub fn handover(idle_ms: Option<i64>, used: Option<u64>, window: u64) -> Handover {
    if let Some(used) = used {
        if window > 0 && used.saturating_mul(2) >= window {
            return Handover::Context { used, window };
        }
    }
    match idle_ms {
        Some(idle_ms) if idle_ms > CACHE_WINDOW_MS => Handover::Idle { idle_ms },
        _ => Handover::Keep,
    }
}

/// The context a conversation held at its newest assistant turn: input, cached and cache-written
/// tokens of the last `usage` record in the transcript at `path`. `None` where it cannot be read
/// or holds none.
pub fn context_used(path: &Path) -> Option<u64> {
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut tail = String::new();
    file.take(TAIL_BYTES).read_to_string(&mut tail).ok()?;
    tail.lines().rev().find_map(used_in)
}

fn used_in(line: &str) -> Option<u64> {
    let entry: serde_json::Value = serde_json::from_str(line).ok()?;
    let usage = entry.get("message")?.get("usage")?;
    let part = |k: &str| usage.get(k).and_then(|v| v.as_u64()).unwrap_or(0);
    let used = part("input_tokens")
        + part("cache_read_input_tokens")
        + part("cache_creation_input_tokens");
    (used > 0).then_some(used)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: i64 = 60_000;

    #[test]
    fn a_builder_inside_the_cache_and_under_half_its_window_keeps_the_scope() {
        assert_eq!(
            handover(Some(54 * MIN), Some(99_999), 200_000),
            Handover::Keep
        );
        assert_eq!(handover(None, None, 200_000), Handover::Keep);
    }

    #[test]
    fn idle_past_the_cache_window_hands_over() {
        assert_eq!(
            handover(Some(56 * MIN), Some(10_000), 200_000),
            Handover::Idle { idle_ms: 56 * MIN }
        );
    }

    #[test]
    fn half_the_window_hands_over_whatever_the_window_is() {
        assert_eq!(
            handover(Some(MIN), Some(100_000), 200_000),
            Handover::Context {
                used: 100_000,
                window: 200_000
            }
        );
        // the same use under a window five times the size is far from half
        assert_eq!(
            handover(Some(MIN), Some(100_000), 1_000_000),
            Handover::Keep
        );
        assert!(matches!(
            handover(Some(MIN), Some(500_000), 1_000_000),
            Handover::Context { .. }
        ));
    }

    #[test]
    fn the_last_usage_record_is_the_context_held() {
        let dir = std::env::temp_dir().join(format!("forge-iss1637-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("agent-a.jsonl");
        std::fs::write(
            &path,
            concat!(
                r#"{"type":"assistant","message":{"usage":{"input_tokens":10,"cache_read_input_tokens":1000,"cache_creation_input_tokens":0}}}"#, "\n",
                r#"{"type":"user","message":{"content":"x"}}"#, "\n",
                r#"{"type":"assistant","message":{"usage":{"input_tokens":5,"cache_read_input_tokens":40000,"cache_creation_input_tokens":2000}}}"#, "\n",
                r#"{"type":"user","message":{"content":"y"}}"#, "\n",
            ),
        )
        .unwrap();
        assert_eq!(context_used(&path), Some(42_005));
        assert_eq!(context_used(&dir.join("none.jsonl")), None);
        let _ = std::fs::remove_dir_all(dir);
    }
}
