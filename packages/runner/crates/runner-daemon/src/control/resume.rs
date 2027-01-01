//! `run resume`: a master resumes a run whose core session failed while the run stays live on this
//! box (ISS-2396 c24, FB-1854). A builder's session failed while its master stood at a dialog; core
//! gave the issue back with no holder, a new declare over the tree was refused as held, and closing
//! the run would have given back a tree holding the builder's uncommitted work. The resume asks core
//! for a session for the same run again, which takes the lease back and the issue to `in_progress`,
//! and writes the new session onto the row. The tree is not touched.

use std::sync::Arc;

use super::runs::{another_master, closes_as_successor};
use super::{ClaimReply, Control};
use crate::run_record::{open_of, said_of, CoreSessions, SessionResumer};

pub(crate) async fn run_resume(ctl: &Arc<Control>, run_id: &str, session_id: &str) -> ClaimReply {
    match ctl.core.as_deref() {
        Some(core) => resume_with(ctl, run_id, session_id, Some(&CoreSessions(core))).await,
        None => resume_with::<CoreSessions<'_>>(ctl, run_id, session_id, None).await,
    }
}

/// What the resume sends core, read off the run's row, or the refusal saying why there is nothing
/// to resume. The ledger is not held while core answers.
fn resumable(
    ctl: &Arc<Control>,
    run_id: &str,
    session_id: &str,
) -> Result<(runner_core::ledger::Run, crate::run_record::Open, String), String> {
    let held = ctl.ledger.lock().expect("ledger poisoned");
    let Some(led) = held.as_ref() else {
        return Err("this daemon has no ledger open, so it can resume nothing".into());
    };
    let run = match led.run(run_id) {
        Ok(Some(run)) => run,
        Ok(None) => return Err(format!("no run {run_id} on this box")),
        Err(e) => return Err(e.to_string()),
    };
    if run.master_session_id != session_id && !closes_as_successor(ctl, &run, session_id) {
        return Err(another_master(ctl, run_id, &run));
    }
    if let Some(by) = run.ended_by.as_deref() {
        return Err(format!(
            "run {run_id} is ended by {by}: \u{ab}{}\u{bb}, so there is no live run to resume; declare a new run over its issues",
            run.ended_reason.as_deref().unwrap_or("no reason recorded")
        ));
    }
    let Some(failed) = run.session_id.clone() else {
        return Err(format!(
            "run {run_id} never opened a session at core, so there is none to resume: the next sweep opens its session"
        ));
    };
    let Some(open) = open_of(led, &run) else {
        return Err(format!(
            "run {run_id}'s row names no project or no issue, so core cannot be asked to resume it"
        ));
    };
    Ok((run, open, failed))
}

pub(crate) async fn resume_with<R: SessionResumer>(
    ctl: &Arc<Control>,
    run_id: &str,
    session_id: &str,
    core: Option<&R>,
) -> ClaimReply {
    let (run, open, failed) = match resumable(ctl, run_id, session_id) {
        Ok(read) => read,
        Err(why) => return ClaimReply::refused(why),
    };
    let Some(core) = core else {
        return ClaimReply::refused(format!(
            "this daemon has no core client, so core cannot be asked to resume run {run_id}"
        ));
    };
    let answer = core.resume(&open, run_id, said_of(&run), &failed).await;
    let session = match answer {
        Ok((session, _)) => session,
        Err(e) => {
            return ClaimReply::refused(format!(
                "core did not resume run {run_id} over its failed session {failed}: {e}. Nothing was written on this box"
            ))
        }
    };
    let held = ctl.ledger.lock().expect("ledger poisoned");
    let written = held
        .as_ref()
        .map(|led| led.resume_session(run_id, &session));
    match written {
        Some(Ok(true)) => {
            tracing::info!("[control] run {run_id} resumed by its master: core session {failed} failed, {session} holds it now");
            ClaimReply {
                ok: true,
                job_id: Some(run_id.to_string()),
                agent_session_id: Some(session_id.to_string()),
                issue_key: None,
                reason: Some(format!(
                    "run {run_id} resumed: core session {session} holds its issues again in place of {failed}, their lease is the run's and they stand at in_progress; its tree {} is as it was",
                    run.worktree_path.display()
                )),
                deny: false,
            }
        }
        Some(Ok(false)) => ClaimReply::refused(format!(
            "core opened session {session} for run {run_id}, and the run was ended on this box while it answered; `forge-runner run close {run_id}` closes that session"
        )),
        Some(Err(e)) => ClaimReply::refused(format!(
            "core opened session {session} for run {run_id}, and it could not be written onto the run: {e}"
        )),
        None => ClaimReply::refused(format!(
            "core opened session {session} for run {run_id}, and this daemon's registry closed while it answered"
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use runner_core::ledger::{Ledger, NewRun, TreeOrigin};

    const MASTER: &str = "sess-a";
    const PROJECT: &str = "proj-1";
    const RUN: &str = "run-1";

    fn ctl(dir: &std::path::Path) -> Arc<Control> {
        let masters = Arc::new(crate::master::Masters::default());
        masters.remember(
            PROJECT,
            crate::master::MasterState {
                session_id: MASTER.into(),
                name: "forge-master-proj".into(),
                last_work: std::time::Instant::now(),
                last_nudge: None,
                mcp_stale_reported: false,
            },
        );
        let mut led = Ledger::open(&dir.join("ledger.db")).unwrap();
        led.create_run_group(NewRun {
            run_id: RUN.into(),
            project_id: PROJECT.into(),
            master_session_id: MASTER.into(),
            worktree_path: dir.join("tree"),
            boot_id: "boot-1".into(),
            issue_keys: vec!["ISS-1".into()],
            role: None,
            requirements: Vec::new(),
            request: None,
            name: None,
            worktree_origin: TreeOrigin::Created,
            worktree_base: None,
            tree_project: None,
        })
        .unwrap();
        led.attach_session(RUN, "session-1").unwrap();
        // core failed session-1 and this box saw it end, while the run stays live here
        led.mark_session_terminal_observed(RUN).unwrap();
        Arc::new(Control {
            tokens: crate::session_tokens::SessionTokens::at(dir.join("tokens.json")),
            activity: Arc::new(runner_core::agent_activity::Activities::new()),
            masters,
            ledger: Arc::new(std::sync::Mutex::new(Some(led))),
            boot_id: "boot-1".into(),
            config_dir: Some(dir.to_path_buf()),
            promises: std::sync::Mutex::new(super::super::GateMemory::default()),
            drain: Arc::new(crate::drain::Drain::new(None)),
            hosts: Arc::new(runner_platform::subagent_host::ProcHosts::system()),
            core: None,
        })
    }

    fn scratch() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("forge-run-resume-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A core that resumes every run as `session-2`, keeping what it was sent.
    #[derive(Default)]
    struct Core {
        sent: std::sync::Mutex<Vec<(String, Vec<String>, String)>>,
        refuse: bool,
    }

    impl SessionResumer for Core {
        async fn resume(
            &self,
            open: &crate::run_record::Open,
            run_id: &str,
            _said: runner_transport::run_sessions::Said<'_>,
            failed_session_id: &str,
        ) -> runner_platform::error::Result<(String, String)> {
            self.sent.lock().unwrap().push((
                run_id.to_string(),
                open.keys.clone(),
                failed_session_id.to_string(),
            ));
            if self.refuse {
                return Err(runner_platform::error::Error::Other(
                    "run-session resume 409: RUN_RESUME_SESSION_LIVE".into(),
                ));
            }
            Ok(("session-2".into(), "pipeline-2".into()))
        }
    }

    fn row(ctl: &Arc<Control>) -> runner_core::ledger::Run {
        let held = ctl.ledger.lock().unwrap();
        held.as_ref().unwrap().run(RUN).unwrap().unwrap()
    }

    #[tokio::test]
    async fn a_live_run_whose_core_session_failed_is_resumed_under_a_new_session() {
        let dir = scratch();
        let ctl = ctl(&dir);
        let core = Core::default();
        let reply = resume_with(&ctl, RUN, MASTER, Some(&core)).await;
        assert!(reply.ok, "{reply:?}");
        assert_eq!(
            core.sent.lock().unwrap().clone(),
            vec![(
                RUN.to_string(),
                vec!["ISS-1".to_string()],
                "session-1".to_string()
            )]
        );
        let run = row(&ctl);
        assert_eq!(run.session_id.as_deref(), Some("session-2"));
        assert!(
            run.session_terminal_at.is_none(),
            "the failed session's end still stands on the row"
        );
        assert!(run.ended_by.is_none());
        let said = reply.reason.unwrap_or_default();
        assert!(
            said.contains("session-2") && said.contains("in_progress"),
            "{said}"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_resume_core_refuses_writes_nothing_and_says_why() {
        let dir = scratch();
        let ctl = ctl(&dir);
        let core = Core {
            refuse: true,
            ..Core::default()
        };
        let reply = resume_with(&ctl, RUN, MASTER, Some(&core)).await;
        assert!(!reply.ok);
        assert!(reply
            .reason
            .unwrap_or_default()
            .contains("RUN_RESUME_SESSION_LIVE"));
        assert_eq!(row(&ctl).session_id.as_deref(), Some("session-1"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn another_masters_run_an_ended_run_and_an_unknown_run_are_refused_by_name() {
        let dir = scratch();
        let ctl = ctl(&dir);
        let core = Core::default();
        let stranger = resume_with(&ctl, RUN, "sess-other", Some(&core)).await;
        assert!(!stranger.ok);
        assert!(stranger.reason.unwrap_or_default().contains("belongs to"));
        let unknown = resume_with(&ctl, "run-9", MASTER, Some(&core)).await;
        assert!(unknown.reason.unwrap_or_default().contains("no run run-9"));
        {
            let held = ctl.ledger.lock().unwrap();
            held.as_ref()
                .unwrap()
                .end_run(RUN, "master", "done")
                .unwrap();
        }
        let ended = resume_with(&ctl, RUN, MASTER, Some(&core)).await;
        assert!(!ended.ok);
        assert!(ended
            .reason
            .unwrap_or_default()
            .contains("is ended by master"));
        assert!(
            core.sent.lock().unwrap().is_empty(),
            "core was asked for a run it may not resume"
        );
        let _ = std::fs::remove_dir_all(dir);
    }
}
