//! `run owner`: whether a running builder already owns a scope (ISS-1637).
//!
//! A builder is cut by scope, not by issue, so before a master dispatches it asks here. The answer
//! is a reading, never a refusal: who the scope's builder is, how long it has been idle, how much of
//! its window it holds, and so whether new scope work goes to it or to a fresh builder that takes
//! the scope with a summary.

use std::path::Path;

use runner_core::ledger::{Ledger, ScopeBuilder};
use runner_core::scope_handover::{self, Handover};
use runner_core::subagent_end;
use runner_platform::standing;
use runner_platform::subagent_host::{read_at, HostRead};

use super::OwnerArgs;

pub(super) fn answer(o: &OwnerArgs) -> anyhow::Result<String> {
    let led = Ledger::open_read_only(&Ledger::default_path()?)?;
    let builder = led.scope_builder(o.project.as_deref(), &o.scope)?;
    let (idle_ms, used) = match &builder {
        Some(b) => (idle_ms(b), context_used(b)),
        None => (None, None),
    };
    let boot = runner_core::inflight::boot_identity();
    let root = standing::system_root();
    let gone = builder
        .as_ref()
        .and_then(|b| gone(b, boot.as_deref(), root.as_deref()));
    Ok(say(
        &o.scope,
        builder.as_ref(),
        gone,
        idle_ms,
        used,
        o.window,
    ))
}

// a builder lives in its master's process: once that has ended nothing reaches it (ISS-2284)
fn gone(b: &ScopeBuilder, boot: Option<&str>, root: Option<&Path>) -> Option<&'static str> {
    if boot.is_some_and(|now| now != b.run.boot_id) {
        return Some("the box restarted since");
    }
    let ended = match (root, b.run.host_pid, b.run.host_start.as_deref()) {
        (Some(root), Some(pid), Some(start)) => read_at(root, pid, start) == HostRead::Gone,
        _ => false,
    };
    let recorded = matches!(
        subagent_end::of_run(&b.run, runner_core::agent_activity::now_ms()),
        subagent_end::Evidence::HostEnded { .. }
    );
    (ended || recorded).then_some("the process it ran in has ended")
}

fn transcript(b: &ScopeBuilder) -> Option<&str> {
    b.run.agent_transcript.as_deref()
}

/// How long the builder has written nothing: its transcript's newest write, or where none can be
/// read, `None` (no evidence is never silence).
fn idle_ms(b: &ScopeBuilder) -> Option<i64> {
    let at = runner_core::transcript_age::last_written(std::path::Path::new(transcript(b)?))?;
    Some((runner_core::agent_activity::now_ms() - at).max(0))
}

fn context_used(b: &ScopeBuilder) -> Option<u64> {
    scope_handover::context_used(std::path::Path::new(transcript(b)?))
}

/// What the master reads, from the facts alone.
pub(super) fn say(
    scope: &str,
    builder: Option<&ScopeBuilder>,
    gone: Option<&str>,
    idle_ms: Option<i64>,
    used: Option<u64>,
    window: u64,
) -> String {
    let Some(b) = builder else {
        return format!(
            "scope {scope}: no builder holds it. Dispatch a fresh one: declare the run with `--scope {scope}` and give the dispatched builder the whole scope, not one issue"
        );
    };
    if let Some(why) = gone {
        let close = if b.running {
            format!(
                " Close its run first: `forge-runner run close {} --reason <why>`.",
                b.run.run_id
            )
        } else {
            String::new()
        };
        return format!(
            "scope {scope}: builder {} (took {}) is gone: {why}, so nothing can be sent to it.{close} Dispatch a fresh one: declare the run with `--scope {scope}` and give it the whole scope",
            b.agent_id,
            b.issues.join(", ")
        );
    }
    let state = if b.running {
        "working an open run"
    } else {
        "finished its last run and can be resumed"
    };
    let figures = format!(
        "{} min idle, {} of {window} tokens",
        idle_ms.map_or("unread".into(), |ms| (ms / 60_000).to_string()),
        used.map_or("unread".into(), |u| u.to_string()),
    );
    let head = format!(
        "scope {scope}: builder {} ({state}; took {}; {figures}).",
        b.agent_id,
        b.issues.join(", ")
    );
    match scope_handover::handover(idle_ms, used, window) {
        Handover::Keep if b.running => format!(
            "{head} It owns the scope: send the new issue to it with SendMessage, and declare its run once it has finished the one it holds (`run declare --scope {scope} --agent {}`); never dispatch a second builder for the scope",
            b.agent_id
        ),
        Handover::Keep => format!(
            "{head} It owns the scope: declare the new issue for it, `run declare --scope {scope} --agent {} ...`, then wake it with SendMessage; a resume needs no Agent dispatch",
            b.agent_id
        ),
        Handover::Idle { .. } => format!(
            "{head} It has been idle past the cache window, so waking it re-reads its whole context uncached: hand over. Ask it for a summary of what it holds, close its runs, and dispatch a fresh builder for the scope (`run declare --scope {scope}`) with that summary in the brief"
        ),
        Handover::Context { .. } => format!(
            "{head} Its context is past half of its window: hand over. Ask it for a summary of what it holds, close its runs, and dispatch a fresh builder for the scope (`run declare --scope {scope}`) with that summary in the brief"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use runner_core::ledger::{NewRun, TreeOrigin};

    fn builder(running: bool) -> ScopeBuilder {
        let dir = std::env::temp_dir().join(format!(
            "forge-owner-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let mut led = Ledger::open(&dir.join("ledger.sqlite")).unwrap();
        let run = led
            .create_run_for(
                NewRun {
                    run_id: "r1".into(),
                    project_id: "p".into(),
                    master_session_id: "m".into(),
                    worktree_path: "/w/r1".into(),
                    boot_id: "b".into(),
                    issue_keys: vec!["ISS-1".into()],
                    role: None,
                    requirement: None,
                    name: None,
                    worktree_origin: TreeOrigin::Created,
                    worktree_base: None,
                },
                Some("web"),
                Some("agent-1"),
            )
            .unwrap();
        if !running {
            led.end_run("r1", "master", "done").unwrap();
        }
        let mut b = led.scope_builder(Some("p"), "web").unwrap().unwrap();
        b.run = run;
        b.running = running;
        let _ = std::fs::remove_dir_all(&dir);
        b
    }

    const MIN: i64 = 60_000;

    #[test]
    fn no_builder_says_to_dispatch_for_the_whole_scope() {
        let said = say("web", None, None, None, None, 200_000);
        assert!(
            said.contains("no builder holds it") && said.contains("--scope web"),
            "{said}"
        );
    }

    #[test]
    fn a_builder_whose_process_ended_or_box_restarted_is_gone_and_never_offered() {
        let root = standing::system_root();
        let mut b = builder(true);
        assert_eq!(
            gone(&b, Some("b"), root.as_deref()),
            None,
            "alive: as today"
        );
        assert_eq!(
            gone(&b, Some("next-boot"), root.as_deref()),
            Some("the box restarted since")
        );
        b.run.host_pid = Some(std::process::id());
        b.run.host_start = Some("0".into());
        let why = gone(&b, Some("b"), root.as_deref());
        assert_eq!(why, Some("the process it ran in has ended"));
        let said = say("web", Some(&b), why, Some(MIN), Some(20_000), 200_000);
        assert!(
            said.contains("is gone") && said.contains("run close r1"),
            "{said}"
        );
        for offered in ["working an open run", "SendMessage", "resume"] {
            assert!(!said.contains(offered), "{offered}: {said}");
        }
    }

    #[test]
    fn a_warm_builder_is_handed_the_work_by_a_resume_never_a_dispatch() {
        let said = say(
            "web",
            Some(&builder(false)),
            None,
            Some(5 * MIN),
            Some(20_000),
            200_000,
        );
        assert!(
            said.contains("--agent agent-1") && said.contains("needs no Agent dispatch"),
            "{said}"
        );
        let busy = say(
            "web",
            Some(&builder(true)),
            None,
            Some(MIN),
            Some(20_000),
            200_000,
        );
        assert!(busy.contains("never dispatch a second builder"), "{busy}");
    }

    #[test]
    fn an_idle_or_full_builder_hands_over_with_a_summary() {
        let idle = say(
            "web",
            Some(&builder(false)),
            None,
            Some(56 * MIN),
            Some(20_000),
            200_000,
        );
        assert!(
            idle.contains("idle past the cache window") && idle.contains("summary"),
            "{idle}"
        );
        let full = say(
            "web",
            Some(&builder(false)),
            None,
            Some(MIN),
            Some(100_000),
            200_000,
        );
        assert!(
            full.contains("past half of its window") && full.contains("summary"),
            "{full}"
        );
        assert!(
            !full.contains("150"),
            "a fixed cap crept into the answer: {full}"
        );
    }
}
