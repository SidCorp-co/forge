//! A session's own `Stop` taught the park its turn's question is missing (ISS-1516, criterion 5):
//! the facts `runner_core::park_hint` decides on, read from the `Stop` payload and from core.
//!
//! A session that ends a turn on a question to a person while an issue it holds records no wait is
//! told once, with the call that records it. Nothing here refuses the work: a read that cannot be
//! made teaches nothing, and the stop that follows the hint is let through.

use std::time::Duration;

use runner_core::park_hint::{hint, last_assistant_text, worth_asking, Held};
use serde_json::Value;

use crate::cmd::api::{get_json, rest_client};
use crate::cmd::Ctx;

/// How long core is given to list the project's issues.
const CORE_WITHIN: Duration = Duration::from_secs(10);
/// The most of a transcript's tail read for the turn's last words.
const TAIL_BYTES: u64 = 256 * 1024;

/// What to teach the session whose turn `payload` ends, or `None`.
pub async fn taught(ctx: &Ctx, payload: &[u8]) -> Option<String> {
    let v: Value = serde_json::from_slice(payload).ok()?;
    let active = v
        .get("stop_hook_active")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    // the transcript's tail is what the session said and read: the issues it names are its own
    let transcript = v
        .get("transcript_path")
        .and_then(Value::as_str)
        .and_then(tail);
    let text = v
        .get("last_assistant_message")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| last_assistant_text(transcript.as_deref()?))?;
    let seen = format!("{}\n{text}", transcript.unwrap_or_default());
    // cheap checks first: core is asked only for a turn that ended on a question
    if !worth_asking(active, &text) {
        return None;
    }
    let project = std::env::var("FORGE_PROJECT_ID")
        .ok()
        .filter(|p| !p.is_empty())?;
    let client = rest_client(ctx).ok()?.ok()?;
    let mut held = Vec::new();
    for status in ["in_progress", "open"] {
        let path = format!("/api/projects/{project}/issues?status={status}&limit=100");
        let page = tokio::time::timeout(CORE_WITHIN, get_json(&client, &path))
            .await
            .ok()?
            .ok()?;
        held.extend(held_in(&page));
    }
    let runner = std::env::current_exe().ok()?.to_str()?.to_string();
    hint(active, &text, &seen, &held, &runner)
}

/// The issues of one list page under a lease (a holder on its work state), with whether each
/// already records a wait on a person. A holder is the box's, shared by its panes, so the caller
/// narrows these to the issues its session names (`park_hint::hint`).
pub fn held_in(page: &Value) -> Vec<Held> {
    page.get("items")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|i| {
            i.get("workState")
                .and_then(|w| w.get("leaseHolder"))
                .and_then(Value::as_str)
                .is_some_and(|h| !h.is_empty())
        })
        .filter_map(|i| {
            let set = |k: &str| i.get(k).is_some_and(|v| !v.is_null());
            Some(Held {
                key: i.get("displayId")?.as_str()?.to_string(),
                status: i.get("status")?.as_str()?.to_string(),
                records_wait: set("waitingKind") || set("waitingOnPersonSince"),
            })
        })
        .collect()
}

fn tail(path: &str) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    f.seek(SeekFrom::Start(len.saturating_sub(TAIL_BYTES)))
        .ok()?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_page_reads_the_issues_a_session_holds_and_whether_each_records_its_wait() {
        let page = serde_json::json!({"items": [
            {"displayId": "ISS-26", "status": "open", "waitingKind": null, "waitingOnPersonSince": null,
             "workState": {"leaseHolder": "forge-master-x"}},
            {"displayId": "ISS-27", "status": "in_progress", "waitingKind": null, "waitingOnPersonSince": "2026-12-02T00:00:00Z",
             "workState": {"leaseHolder": "forge-master-x"}},
            {"displayId": "ISS-28", "status": "open", "waitingKind": null, "waitingOnPersonSince": null, "workState": null},
        ]});
        assert_eq!(
            held_in(&page),
            vec![
                Held {
                    key: "ISS-26".into(),
                    status: "open".into(),
                    records_wait: false
                },
                Held {
                    key: "ISS-27".into(),
                    status: "in_progress".into(),
                    records_wait: true
                },
            ]
        );
    }
}
