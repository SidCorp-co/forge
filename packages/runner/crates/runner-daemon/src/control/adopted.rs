use std::path::Path;

use super::{AdoptedPane, ClaimReply, Control, HookNames, Request};

/// A hook here holds no token: only a pane an adoption watches is heard, and only from a process
/// running inside that pane.
pub(super) fn adopted_reply(ctl: &Control, req: Request, peer: Option<u32>) -> ClaimReply {
    let Request::AdoptedEvent {
        socket_path,
        pane_id,
        event,
        agent_id,
        conversation_id,
        agent_type,
        transcript_path,
    } = req
    else {
        return ClaimReply::refused("not an adopted session's event");
    };
    let pane = AdoptedPane {
        socket_path,
        pane_id,
    };
    let names = HookNames {
        agent_id,
        conversation_id,
        agent_type,
        transcript_path,
    };
    let held = ctl.ledger.lock().expect("ledger poisoned");
    let Some(led) = held.as_ref() else {
        return ClaimReply::refused(
            "this box holds no ledger, so no adopted session can be looked up and the event was not recorded",
        );
    };
    let ancestry = peer.map(|p| {
        runner_workspace::worktree_processes::ancestry(
            Path::new(runner_workspace::worktree_processes::PROC),
            p,
        )
    });
    match crate::adopted::record_event(
        led,
        &ctl.activity,
        &pane,
        &event,
        &names,
        ancestry.as_ref(),
    ) {
        Ok(Ok((name, doing))) => ClaimReply {
            ok: true,
            job_id: None,
            agent_session_id: Some(crate::adopted::activity_key(&name)),
            issue_key: None,
            reason: Some(format!("{doing:?}")),
            deny: false,
        },
        Ok(Err(refusal)) => ClaimReply::refused(refusal.to_string()),
        Err(e) => ClaimReply::refused(format!(
            "the ledger could not be read for the adoption of pane {} ({e}); the event was not recorded",
            pane.pane_id
        )),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::UnixStream;

    use super::super::credential_refused_tests::ctl;
    use super::super::{adopted_event_frame, serve_one};
    use super::*;

    async fn asked(ctl: &Arc<Control>, frame: serde_json::Value) -> ClaimReply {
        let (near, far) = UnixStream::pair().unwrap();
        let served = tokio::spawn(serve_one(ctl.clone(), far));
        let mut near = BufReader::new(near);
        near.get_mut()
            .write_all(format!("{frame}\n").as_bytes())
            .await
            .unwrap();
        let mut answer = String::new();
        near.read_line(&mut answer).await.unwrap();
        served.await.unwrap();
        serde_json::from_str(&answer).unwrap()
    }

    #[tokio::test]
    async fn an_adopted_pane_s_tokenless_event_is_heard_and_an_unadopted_one_refused_by_name() {
        let mut led = runner_core::ledger::Ledger::open(Path::new(":memory:")).unwrap();
        let ctl = Arc::new(Control {
            ledger: Arc::new(std::sync::Mutex::new(None)),
            ..Arc::try_unwrap(ctl()).ok().unwrap()
        });
        let pane = AdoptedPane {
            socket_path: "/tmp/tmux-1000/roto".into(),
            pane_id: "%0".into(),
        };
        let frame = adopted_event_frame(&pane, "UserPromptSubmit", &HookNames::default());
        let reply = asked(&ctl, frame.clone()).await;
        assert!(
            !reply.ok
                && reply
                    .reason
                    .as_deref()
                    .unwrap_or_default()
                    .contains("no ledger")
        );

        led.adopt(&runner_core::ledger::NewAdoption {
            name: "roto".into(),
            socket: "roto".into(),
            target: "roto-crm".into(),
            socket_path: pane.socket_path.clone(),
            pane_id: "%7".into(),
            pane_pid: None,
            session: "roto-crm".into(),
            folder: "/f".into(),
            role: "ops".into(),
        })
        .unwrap()
        .unwrap();
        *ctl.ledger.lock().unwrap() = Some(led);
        let reply = asked(&ctl, frame.clone()).await;
        let reason = reply.reason.unwrap_or_default();
        assert!(
            !reply.ok && reason.starts_with("SESSION_NOT_ADOPTED"),
            "{reason}"
        );
        assert!(ctl.activity.get("adopted:roto").is_none());

        let ours = AdoptedPane {
            pane_id: "%7".into(),
            ..pane
        };
        let reply = asked(
            &ctl,
            adopted_event_frame(&ours, "UserPromptSubmit", &HookNames::default()),
        )
        .await;
        assert!(reply.ok, "{:?}", reply.reason);
        assert_eq!(reply.agent_session_id.as_deref(), Some("adopted:roto"));
        assert_eq!(
            ctl.activity.get("adopted:roto").map(|a| a.doing()),
            Some(runner_core::agent_activity::Doing::Working)
        );
    }
}
