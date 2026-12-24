//! What a session is taught when it ends a turn on a question to a person while an issue it holds
//! records no wait (ISS-1516, criterion 5).
//!
//! The master skill's rule, "a row that waits on a person says so on the issue", had no check
//! behind it: a master asked a land/hold decision in its own reply, left the issue `open` with no
//! park, and sat `blocked` for eighteen hours while the room's agent, which reads the issue,
//! answered that nothing was running. The `Stop` hook asks this module once the turn's last words
//! and the issues the session holds are read elsewhere (`forge-runner/src/cmd/hook/park.rs`).
//!
//! It TEACHES (project rule prompt-is-a-map, owner 2026-11-05): the answer names the missing park
//! and the call that records it, and is given once per turn — a stop that follows it is let through
//! whatever the session did, so the work is never refused and no loop can form. The decision holds
//! no socket, no file and no network.

/// One issue the session holds, as the project's issue list reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Held {
    pub key: String,
    pub status: String,
    /// Whether the issue already records a wait on a person: a `needs_info` park, a waiting kind,
    /// or a `waitingOnPersonSince`.
    pub records_wait: bool,
}

/// Whether the text's last words are a question put to someone: its last line ends in a question
/// mark, once the markdown and quotation marks a reply closes with are set aside.
pub fn ends_on_question(text: &str) -> bool {
    let Some(last) = text.lines().rev().find(|l| !l.trim().is_empty()) else {
        return false;
    };
    last.trim_end_matches(|c: char| {
        c.is_whitespace() || matches!(c, '*' | '_' | '`' | ')' | '"' | '\'' | '”' | '’' | '」')
    })
    .ends_with(['?', '？'])
}

/// The text of the last assistant message in a transcript (Claude Code's JSONL), for a `Stop`
/// payload that carries no `last_assistant_message` of its own.
pub fn last_assistant_text(jsonl: &str) -> Option<String> {
    jsonl.lines().rev().find_map(|line| {
        let v: serde_json::Value = serde_json::from_str(line).ok()?;
        if v.get("type")?.as_str()? != "assistant" {
            return None;
        }
        let text: String = v
            .get("message")?
            .get("content")?
            .as_array()?
            .iter()
            .filter(|b| b.get("type").and_then(|t| t.as_str()) == Some("text"))
            .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join("\n");
        (!text.trim().is_empty()).then_some(text)
    })
}

/// Whether `seen` names `key` as a whole key: `ISS-2` is not named by `ISS-26`.
pub fn names_key(seen: &str, key: &str) -> bool {
    if key.is_empty() {
        return false;
    }
    let word = |c: char| c.is_alphanumeric() || c == '-' || c == '_';
    seen.match_indices(key).any(|(at, _)| {
        let before = seen[..at].chars().next_back();
        let after = seen[at + key.len()..].chars().next();
        !before.is_some_and(word) && !after.is_some_and(word)
    })
}

/// Whether the turn is one to read the issues for: it does not already follow this hint and it ended
/// on a question. Core is asked only then.
pub fn worth_asking(stop_hook_active: bool, last_text: &str) -> bool {
    !stop_hook_active && ends_on_question(last_text)
}

/// The teaching for a turn that ends on `last_text`, or `None` where there is nothing to teach:
/// the stop already follows this hint (`stop_hook_active`), the turn did not end on a question, or
/// every issue this session holds already records its wait. `seen` is what the session has said
/// and read (its transcript's tail and last words): a lease on the project's work state names a
/// box's holder, shared by every pane on it, so only an issue the session itself names is its own
/// (ISS-1516, criterion 5: "names only the issues this session holds").
pub fn hint(
    stop_hook_active: bool,
    last_text: &str,
    seen: &str,
    held: &[Held],
    runner: &str,
) -> Option<String> {
    if !worth_asking(stop_hook_active, last_text) {
        return None;
    }
    let unrecorded: Vec<&Held> = held
        .iter()
        .filter(|h| !h.records_wait && names_key(seen, &h.key))
        .collect();
    let first = unrecorded.first()?;
    let keys = unrecorded
        .iter()
        .map(|h| format!("{} ({})", h.key, h.status))
        .collect::<Vec<_>>()
        .join(", ");
    Some(format!(
        "Your turn ends on a question to a person, and {keys} {} held by you with no wait recorded: \
         the missing park is `needs_info` (waitingKind person) carrying that question. Nothing on \
         the issue says it waits, so whoever reads the issue, the room's agent included, reads it \
         as running or idle and cannot answer for it. If the question is about it, record the \
         wait before you stop: `{runner} api issues/{key}/transition -X POST -d '{{\"toStatus\":\"needs_info\",\
         \"reason\":\"<the question, as you asked it>\",\"waitingKind\":\"person\",\"needs\":\"<the ask, \
         with your recommendation>\"}}'`. If it is about none of them, stop again: this is said once \
         per turn and your stop is not refused.",
        if unrecorded.len() == 1 { "is" } else { "are" },
        key = first.key,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ASKED: &str =
        "ISS-26 is built, 25 commits.\n\nLand it now or hold for the owner's check?";

    fn held(key: &str, records_wait: bool) -> Held {
        Held {
            key: key.into(),
            status: "open".into(),
            records_wait,
        }
    }

    #[test]
    fn a_turn_ending_on_a_question_with_no_wait_recorded_is_taught_the_missing_park() {
        let said = hint(
            false,
            ASKED,
            ASKED,
            &[held("ISS-26", false)],
            "forge-runner",
        )
        .expect("taught");
        assert!(said.contains("ISS-26 (open)"));
        assert!(said.contains("needs_info"));
        assert!(said.contains("forge-runner api issues/ISS-26/transition"));
        assert!(said.contains("your stop is not refused"));
    }

    #[test]
    fn nothing_is_taught_where_the_wait_is_recorded_the_turn_is_no_question_or_the_stop_follows_a_hint(
    ) {
        let recorded = [held("ISS-26", true)];
        assert_eq!(hint(false, ASKED, ASKED, &recorded, "forge-runner"), None);
        assert_eq!(hint(false, ASKED, ASKED, &[], "forge-runner"), None);
        let open = [held("ISS-26", false)];
        assert_eq!(
            hint(
                false,
                "Landed ISS-26.",
                "Landed ISS-26.",
                &open,
                "forge-runner"
            ),
            None
        );
        assert_eq!(hint(true, ASKED, ASKED, &open, "forge-runner"), None);
    }

    #[test]
    fn only_the_issues_without_a_wait_are_named() {
        let said = hint(
            false,
            ASKED,
            "ISS-1 ISS-2 ISS-3",
            &[
                held("ISS-1", true),
                held("ISS-2", false),
                held("ISS-3", false),
            ],
            "forge-runner",
        )
        .unwrap();
        assert!(said.contains("ISS-2 (open), ISS-3 (open) are held"));
        assert!(!said.contains("ISS-1 "));
    }

    #[test]
    fn only_an_issue_the_session_names_is_its_own_not_every_lease_on_the_box() {
        let leased = [
            held("ISS-26", false),
            held("ISS-27", false),
            held("ISS-2", false),
        ];
        // ISS-27 is held under the same box holder by another pane; ISS-2 is not ISS-26
        let said = hint(false, ASKED, "worked ISS-26 today", &leased, "forge-runner").unwrap();
        assert!(said.contains("ISS-26 (open) is held"), "{said}");
        assert!(
            !said.contains("ISS-27") && !said.contains("ISS-2 "),
            "{said}"
        );
        // a session that names none of the leased issues is taught nothing
        assert_eq!(
            hint(false, ASKED, "no keys here", &leased, "forge-runner"),
            None
        );
    }

    #[test]
    fn a_key_is_named_whole_or_not_at_all() {
        assert!(names_key("land (ISS-26)?", "ISS-26"));
        assert!(names_key("ISS-26", "ISS-26"));
        assert!(!names_key("ISS-261 and XISS-26 and ISS-26-b", "ISS-26"));
        assert!(!names_key("ISS-2", "ISS-26"));
        assert!(!names_key("anything", ""));
    }

    #[test]
    fn a_question_closes_a_reply_through_markdown_and_quotes() {
        for q in [
            "Land it?",
            "Land it? **",
            "Land it?\"",
            "(Land it?)",
            "Land it？\n\n",
        ] {
            assert!(ends_on_question(q), "{q:?}");
        }
        for not in ["Landed.", "Is it landed? Yes.", "", "  \n"] {
            assert!(!ends_on_question(not), "{not:?}");
        }
    }

    #[test]
    fn the_last_assistant_message_is_read_from_a_transcript() {
        let t = concat!(
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"first"}]}}"#,
            "\n",
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash"},{"type":"text","text":"Land it?"}]}}"#,
            "\n",
            r#"{"type":"user","message":{"content":"ok"}}"#,
            "\n",
        );
        assert_eq!(last_assistant_text(t).as_deref(), Some("Land it?"));
        assert_eq!(last_assistant_text("not json\n"), None);
    }
}
