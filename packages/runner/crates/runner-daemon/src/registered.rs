//! Keeps each registered agent session's record current on core (ISS-2414): every look reads the
//! session's own files and tells core what changed. Nothing here runs, restarts or deletes a session.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use runner_core::ledger::{Ledger, Registered};
use runner_transport::registered_agents::{self as api, AgentReport, LastTurn};
use runner_transport::CoreClient;
use runner_workspace::codex_session::{self, Seen, Where};

pub const EVERY: Duration = Duration::from_secs(15);

/// Resent while unchanged, so core's `reportedAt` says the box still looks.
pub const RESEND_EVERY_MS: i64 = 10 * 60_000;

pub fn look(r: &Registered, known: Option<&Path>, now_ms: i64) -> Seen {
    let sid = PathBuf::from(&r.session_id_file);
    let log = r.caller_log.as_ref().map(PathBuf::from);
    let home = PathBuf::from(&r.codex_home);
    codex_session::observe(
        &Where {
            session_id_file: &sid,
            caller_log: log.as_deref(),
            codex_home: &home,
            known_transcript: known,
            stale_after_ms: r.stale_after_ms,
        },
        now_ms,
    )
}

pub fn report_of(r: &Registered, seen: &Seen) -> AgentReport {
    AgentReport {
        name: r.name.clone(),
        project: r.project.clone(),
        manager: r.manager.clone(),
        program: r.program.clone(),
        session_id_file: r.session_id_file.clone(),
        session_id: seen.session_id.clone(),
        transcript: seen.transcript.as_ref().map(|p| p.display().to_string()),
        caller_log: r.caller_log.clone(),
        state: seen.state,
        reason: seen.reason.clone(),
        last_turn: seen.last_turn.as_ref().map(|t| LastTurn {
            at: t.at_ms,
            by: t.by.clone(),
            summary: t.summary.clone(),
        }),
    }
}

#[expect(
    async_fn_in_trait,
    reason = "a test seam implemented only inside this workspace; no caller needs its future to be Send"
)]
pub trait Core {
    async fn report(&self, agents: &[AgentReport]) -> std::result::Result<(), String>;
}

impl Core for CoreClient {
    async fn report(&self, agents: &[AgentReport]) -> std::result::Result<(), String> {
        api::report(self, agents).await.map_err(|e| e.to_string())
    }
}

#[derive(Default)]
pub struct Watch {
    sent: Option<(String, i64)>,
    unheard: Option<String>,
    transcripts: HashMap<String, PathBuf>,
}

impl Watch {
    /// One look over every registration; answers the reports it built, sent or not.
    pub async fn pass(
        &mut self,
        rows: &[Registered],
        core: &impl Core,
        now_ms: i64,
    ) -> Vec<AgentReport> {
        if rows.is_empty() {
            self.sent = None;
            return Vec::new();
        }
        let mut reports = Vec::new();
        for r in rows {
            let seen = look(
                r,
                self.transcripts.get(&r.name).map(PathBuf::as_path),
                now_ms,
            );
            match &seen.transcript {
                Some(p) => self.transcripts.insert(r.name.clone(), p.clone()),
                None => self.transcripts.remove(&r.name),
            };
            reports.push(report_of(r, &seen));
        }
        let print = format!("{reports:?}");
        let due = match &self.sent {
            Some((last, at)) => *last != print || now_ms - at >= RESEND_EVERY_MS,
            None => true,
        };
        if !due {
            return reports;
        }
        match core.report(&reports).await {
            Ok(()) => {
                self.sent = Some((print, now_ms));
                self.unheard = None;
            }
            Err(e) => {
                if self.unheard.as_deref() != Some(&e) {
                    tracing::warn!(
                        "[registered] core was not told the registered sessions' state ({e}); sent again next look"
                    );
                    self.unheard = Some(e);
                }
            }
        }
        reports
    }
}

pub async fn run(client: CoreClient, mut cancel: tokio::sync::watch::Receiver<bool>) {
    let client = client.bounded(crate::session_beat::CALL_BOUND);
    let mut watch = Watch::default();
    let mut ledger: Option<Ledger> = None;
    let mut tick = tokio::time::interval(EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = tick.tick() => {
                if ledger.is_none() {
                    ledger = Ledger::default_path().and_then(|p| Ledger::open(&p)).ok();
                }
                let Some(led) = ledger.as_ref() else { continue };
                let rows = match led.registered_agents() {
                    Ok(rows) => rows,
                    Err(e) => {
                        tracing::warn!("[registered] the ledger's registrations could not be read: {e}");
                        continue;
                    }
                };
                let now = runner_core::agent_activity::now_ms();
                watch.pass(&rows, &client, now).await;
            }
            _ = cancel.changed() => { if *cancel.borrow() { break; } }
        }
    }
}

#[cfg(test)]
mod tests;
