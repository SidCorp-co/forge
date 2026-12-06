//! A subagent's start, and which run it takes: the one its master declared for an Agent call, the
//! one declared for it by `--agent` when its master resumes it (ISS-1637), or none for a finished
//! builder woken with no run declared for it (ISS-1366).

use super::*;

/// A subagent started: it takes the run its master declared for it.
///
/// A start is also the subagent heard from, in a process that is running now,
/// so an end recorded for the pane it ran in before no longer speaks for it,
/// and where the lead's hook names its transcript the run keeps that path from
/// its first turn rather than from its first stop (ISS-1312).
pub(crate) fn bind_declared(
    ctl: &Arc<Control>,
    agent_id: Option<&str>,
    agent_type: Option<&str>,
    session_id: &str,
    at_ms: i64,
    lead: Option<&str>,
) {
    let Some(child) = agent_id else { return };
    let transcript = lead
        .map(Path::new)
        .filter(|p| p.is_absolute())
        .and_then(|p| runner_core::transcript_age::child_transcript(p, child))
        .map(|p| p.to_string_lossy().into_owned());
    let roles = ctl
        .config_dir
        .as_deref()
        .and_then(runner_core::dispatch_gate::shipped_roles);
    let mut held = ctl.ledger.lock().expect("ledger poisoned");
    let Some(led) = held.as_mut() else { return };
    let heard = |led: &runner_core::ledger::Ledger, run_id: &str| {
        if let Err(e) = led.note_subagent_started(run_id, at_ms, transcript.as_deref()) {
            tracing::warn!("[control] run {run_id}: cannot note that {child} started: {e}");
        }
    };
    let pending = match led.unbound_run_for_master(session_id, &ctl.boot_id) {
        Ok(pending) => pending,
        Err(e) => {
            tracing::warn!("[control] cannot read declared runs: {e}");
            return;
        }
    };
    let waiting = pending.as_ref().map(|r| r.run_id.as_str());
    if woken_again(ctl, led, child, waiting, session_id) {
        return;
    }
    let mut turned_away: Option<(String, String)> = None;
    if let Some(run) = pending {
        let promise = ctl
            .promises
            .lock()
            .expect("promises poisoned")
            .promised
            .get(&run.run_id)
            .cloned();
        let promised_role = promise.as_ref().and_then(|p| p.role.clone());
        match runner_core::dispatch_gate::claims_the_run(
            agent_type,
            roles.as_ref(),
            promised_role.as_deref(),
        ) {
            Ok(()) => {
                match led.bind_agent(&run.run_id, child) {
                    Ok(true) => {
                        heard(led, &run.run_id);
                        let mut memory = ctl.promises.lock().expect("promises poisoned");
                        memory.promised.remove(&run.run_id);
                        if let Some(p) = promise {
                            memory.took(led, &run.run_id, p.tool_use);
                        }
                        tracing::info!("[control] run {} is subagent {child}", run.run_id)
                    }
                    Ok(false) => match led.run_for_agent(child) {
                        Ok(Some(holder)) => {
                            heard(led, &holder.run_id);
                            tracing::warn!(
                                "[control] subagent {child} started under master session {session_id} and answers to open run {} (declared for it, or the one it holds), so run {} stays unbound for the dispatch the gate lets through: a subagent answers to one open run",
                                holder.run_id,
                                run.run_id
                            )
                        }
                        _ => tracing::debug!(
                            "[control] run {} was already bound when {child} started",
                            run.run_id
                        ),
                    },
                    Err(e) => tracing::warn!("[control] cannot bind {child}: {e}"),
                }
                return;
            }
            Err(why) => {
                tracing::info!(
                    "[control] subagent {child} started under master session {session_id} and is not run {}'s: {why}. The run stays unbound for the subagent dispatched for it",
                    run.run_id
                );
                turned_away = Some((run.run_id, why));
            }
        }
    }
    match classify_start(
        led.run_for_agent(child)
            .map(|r| r.map(|run| run.run_id))
            .map_err(|e| e.to_string()),
    ) {
        StartKind::Replay(run_id) => {
            heard(led, &run_id);
            tracing::debug!(
                "[control] subagent {child} is already run {run_id}, so its start is a replay"
            )
        }
        StartKind::Undeclared => undeclared_child(ctl, child, agent_type, turned_away.as_ref()),
        StartKind::Unreadable(e) => unreadable_ledger(ctl, child, &e),
    }
}

/// Whether `child`'s start is its master waking it again, which takes no run.
///
/// A start is a subagent's first, or a finished one its master woke with
/// `SendMessage`: Claude Code fires `SubagentStart` for both. Only the first is
/// an Agent call the gate let through, so a subagent that answered to a run
/// before takes no run, and the one declared waits for its dispatch (ISS-1366,
/// FB-780: a woken builder took it, the dispatch after it was refused as
/// undeclared, and the builder was held to issues it never took). A subagent
/// still on an open run is not this: its start is a replay of that run's.
fn woken_again(
    ctl: &Arc<Control>,
    led: &runner_core::ledger::Ledger,
    child: &str,
    pending: Option<&str>,
    session_id: &str,
) -> bool {
    let before = match led.last_run_of_agent(child) {
        Ok(Some(before)) if before.ended_by.is_some() => before,
        Ok(_) => return false,
        Err(e) => {
            unreadable_ledger(ctl, child, &e.to_string());
            return true;
        }
    };
    match pending {
        Some(run) => tracing::warn!(
            "[control] subagent {child} was woken again under master session {session_id}: it answered to run {}, which is ended, and a resume makes no Agent call, so it takes no run. Run {run} stays unbound for the dispatch the gate lets through",
            before.run_id
        ),
        None => tracing::info!(
            "[control] subagent {child} was woken again: it answered to run {}, which is ended, and a resume takes no run",
            before.run_id
        ),
    }
    true
}
