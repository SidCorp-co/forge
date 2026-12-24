use super::*;

/// The newest decisive record in this master's own conversation, however old.
/// The report to core takes it only while it is fresh; the re-ask reads it
/// whatever its age.
pub(crate) fn account_record(
    repo: &std::path::Path,
    conversation: Option<&str>,
    now_unix: i64,
) -> Option<master_limit::Decisive> {
    let id = conversation.filter(|c| !c.is_empty())?;
    let path = conversation_transcript(repo, id)?;
    let tail = master_limit::read_tail(&path)?;
    master_limit::newest_record(&tail, now_unix)
}

/// Whether the pane this daemon placed at `placed_at_ms` has met the tool error that says its
/// `forge` server is not connected (ISS-1639). A pane with neither a placement nor a process start says
/// nothing rather than read a record an earlier pane wrote.
/// Where a pane's own life begins for the `forge` loss: this daemon's placement of it, else the start
/// of the process behind it. A daemon restarted after it placed the pane holds no placement, and the
/// loss read nothing for such a pane for as long as it ran (ISS-1689).
pub(crate) fn lost_since_ms(
    placed_at_ms: Option<i64>,
    process_started_ms: Option<i64>,
) -> Option<i64> {
    placed_at_ms.or(process_started_ms)
}

pub(crate) fn mcp_lost_record(
    transcript: Option<&std::path::Path>,
    placed_at_ms: Option<i64>,
    now_ms: i64,
) -> Option<runner_transport::master_verdict::McpLost> {
    let tail = master_limit::read_tail(transcript?)?;
    let (detail, at, millis) = master_limit::forge_lost_since(&tail, placed_at_ms? / 1000)?;
    let ago_ms = u64::try_from(now_ms.saturating_sub(at.saturating_mul(1000) + i64::from(millis)))
        .unwrap_or(0);
    Some(runner_transport::master_verdict::McpLost { detail, ago_ms })
}

pub(crate) async fn report_account_limit(
    client: &CoreClient,
    said: &[master_limit::Decisive],
    now_unix: i64,
) {
    let Some(record) = master_limit::newest_wire(said, now_unix) else {
        return;
    };
    match master_api::send_limit_record(client, &record).await {
        Ok(answer) => match (answer.outcome.as_str(), &record) {
            ("reported", master_api::LimitRecord::Refused { reason, detail, .. }) => {
                tracing::warn!(
                    "[master] this box's Claude account is capped ({reason}) — core holds it: {detail}"
                );
            }
            ("cleared", _) => tracing::info!(
                "[master] this box's Claude account answered a turn — the limit core was holding is lifted"
            ),
            ("unreadable", master_api::LimitRecord::Unreadable { slug }) => tracing::warn!(
                "[master] this box's Claude account refused a turn with `{slug}`, which this binary has not been taught to read — nothing was reported, so core will go on calling this box healthy until it is taught that name"
            ),
            _ => {}
        },
        Err(e) => tracing::warn!(
            "[master] could not give core this box's account record: {e} — core decides nothing about the account until it can be reached, and this is sent again next sweep"
        ),
    }
}

#[cfg(test)]
mod mcp_lost_tests {
    use super::*;

    const LOST: &str = r#"{"type":"user","timestamp":"2026-12-06T11:00:00.500Z","message":{"content":[{"type":"tool_result","is_error":true,"content":"MCP server \"forge\" is not connected"}]}}"#;

    /// ISS-1689: a pane adopted after a daemon restart has no placement here; its process start
    /// stands in, and the loss it met since then is read. Red before: `placed_at_ms?` returned None.
    #[test]
    fn an_adopted_pane_reads_its_loss_from_its_process_start() {
        let dir = std::env::temp_dir().join(format!("iss1689-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let t = dir.join("t.jsonl");
        std::fs::write(&t, format!("{LOST}\n")).unwrap();
        let started = 1_796_552_400_000; // 2026-12-06T10:20:00Z, before the error
        let now = started + 3_600_000;
        assert_eq!(lost_since_ms(None, Some(started)), Some(started));
        assert_eq!(lost_since_ms(Some(7), Some(started)), Some(7));
        let got = mcp_lost_record(Some(&t), lost_since_ms(None, Some(started)), now);
        assert!(got.is_some_and(|l| l.detail.contains("is not connected")));
        // neither a placement nor a start: nothing is read
        assert!(mcp_lost_record(Some(&t), lost_since_ms(None, None), now).is_none());
        // an error written before the process started is a pane that is gone
        assert!(mcp_lost_record(Some(&t), Some(now), now + 1).is_none());
        let _ = std::fs::remove_file(&t);
    }
}
