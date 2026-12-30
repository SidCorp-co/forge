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
    let cfg = runner_platform::config::Config::load()?;
    let bindings: Vec<Bound> = cfg
        .bindings
        .iter()
        .filter_map(|(slug, b)| {
            Some(Bound {
                slug: slug.clone(),
                id: b.project_id.clone()?,
                repo: b.repo_path.clone(),
            })
        })
        .collect();
    let project = project_asked(
        o.project.as_deref(),
        std::env::var("FORGE_PROJECT_ID").ok().as_deref(),
        std::env::current_dir().ok().as_deref(),
        &bindings,
    )
    .map_err(|why| anyhow::anyhow!("{why}"))?;
    let led = Ledger::open_read_only(&Ledger::default_path()?)?;
    let builder = led.scope_builder(Some(&project), &o.scope)?;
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

/// A project this box binds: its short name, its id and its checkout.
pub(super) struct Bound {
    pub slug: String,
    pub id: String,
    pub repo: std::path::PathBuf,
}

/// The project a scope is asked about (ISS-2284 c85): the one named, by short name or id, else the
/// one the asking pane serves (`FORGE_PROJECT_ID`) or whose checkout it stands in. One this box
/// does not bind is refused by name; where none can be told the answer asks for it, naming no
/// builder, since another project's builder is never the asker's.
pub(super) fn project_asked(
    named: Option<&str>,
    pane: Option<&str>,
    cwd: Option<&Path>,
    bindings: &[Bound],
) -> Result<String, String> {
    let known = || {
        let list: Vec<String> = bindings
            .iter()
            .map(|b| format!("{} ({})", b.slug, b.id))
            .collect();
        if list.is_empty() {
            "none".to_string()
        } else {
            list.join(", ")
        }
    };
    if let Some(named) = named.map(str::trim).filter(|n| !n.is_empty()) {
        return bindings
            .iter()
            .find(|b| b.slug == named || b.id.eq_ignore_ascii_case(named))
            .map(|b| b.id.clone())
            .ok_or_else(|| {
                format!(
                    "project {named} is not one this box binds, so who owns a scope there cannot be said here: it binds {}. Name one of them by short name or id",
                    known()
                )
            });
    }
    if let Some(id) = pane.map(str::trim).filter(|p| !p.is_empty()) {
        return Ok(id.to_string());
    }
    let here = cwd.and_then(|c| {
        bindings
            .iter()
            .filter(|b| c.starts_with(&b.repo))
            .max_by_key(|b| b.repo.as_os_str().len())
    });
    here.map(|b| b.id.clone()).ok_or_else(|| {
        format!(
            "which project this is asked for cannot be told: this pane names no FORGE_PROJECT_ID and stands in no checkout this box binds ({}). Ask again with --project <short name or id>",
            known()
        )
    })
}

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
                    requirements: Vec::new(),
                    name: None,
                    worktree_origin: TreeOrigin::Created,
                    worktree_base: None,
                    tree_project: None,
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

    fn two_projects() -> Vec<Bound> {
        vec![
            Bound {
                slug: "forge".into(),
                id: "d1bb4907-74d9-4228-85ff-76121523af7d".into(),
                repo: "/w/forge".into(),
            },
            Bound {
                slug: "epod".into(),
                id: "6f1d0c3a-1b2c-4d5e-8f90-a1b2c3d4e5f6".into(),
                repo: "/w/epod".into(),
            },
        ]
    }

    #[test]
    fn the_project_is_the_asking_checkout_s_and_a_short_name_reads_as_its_id() {
        let b = two_projects();
        let forge = "d1bb4907-74d9-4228-85ff-76121523af7d";
        let epod = "6f1d0c3a-1b2c-4d5e-8f90-a1b2c3d4e5f6";
        assert_eq!(
            project_asked(Some("forge"), None, None, &b).as_deref(),
            Ok(forge)
        );
        assert_eq!(
            project_asked(Some(forge), None, None, &b).as_deref(),
            Ok(forge)
        );
        let tree = Path::new("/w/epod/.claude/worktrees/b1");
        assert_eq!(
            project_asked(None, None, Some(tree), &b).as_deref(),
            Ok(epod)
        );
        assert_eq!(
            project_asked(None, Some(forge), Some(tree), &b).as_deref(),
            Ok(forge)
        );
        let unknown = project_asked(Some("sidpeak"), None, None, &b).unwrap_err();
        assert!(
            unknown.contains("sidpeak is not one this box binds") && unknown.contains("forge ("),
            "{unknown}"
        );
        let untold = project_asked(None, None, Some(Path::new("/tmp")), &b).unwrap_err();
        assert!(
            untold.contains("--project <short name or id>") && !untold.contains("builder"),
            "{untold}"
        );
    }

    #[test]
    fn a_builder_bound_in_one_project_is_never_the_answer_in_another() {
        let dir = std::env::temp_dir().join(format!("forge-owner-two-{}", uuid::Uuid::new_v4()));
        let mut led = Ledger::open(&dir.join("ledger.sqlite")).unwrap();
        led.create_run_for(
            NewRun {
                run_id: "r1".into(),
                project_id: "first".into(),
                master_session_id: "m".into(),
                worktree_path: "/w/r1".into(),
                boot_id: "b".into(),
                issue_keys: vec!["ISS-1".into()],
                role: None,
                requirements: Vec::new(),
                name: None,
                worktree_origin: TreeOrigin::Created,
                worktree_base: None,
                tree_project: None,
            },
            Some("product-debt"),
            Some("agent-1"),
        )
        .unwrap();
        assert!(led
            .scope_builder(Some("second"), "product-debt")
            .unwrap()
            .is_none());
        assert!(led
            .scope_builder(Some("first"), "product-debt")
            .unwrap()
            .is_some());
        drop(led);
        let _ = std::fs::remove_dir_all(&dir);
    }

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
