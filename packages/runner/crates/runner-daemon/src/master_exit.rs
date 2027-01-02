/*
 * What a resident master holds: the runs it declared and whether each is over.
 *
 * When an idle master may end is core's verdict (`masters/verdict.ts`, ADR
 * 0009 What core takes over: Retirement); this reads the facts it is judged on,
 * which only this box's ledger and process table hold.
 */

use runner_core::ledger::{Ledger, MasterRow};
use runner_core::subagent_end;
use runner_platform::error::Result;
use runner_workspace::close_loop;

/// One child run, reduced to what core's retirement verdict asks of it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Child {
    pub run_id: String,
    pub closed: bool,
    /// The newest close mark the ledger stamped for it, in unix seconds. `None`
    /// where no mark carries a time.
    pub closed_at: Option<i64>,
}

/// One run a resident master still holds, named the way an operator who is
/// about to end that master needs it named.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeldRun {
    pub run_id: String,
    /// The master session the run answers to. Printed because a stand-down
    /// that named a project's runs rather than this master's would ask an
    /// operator to force past work belonging to somebody else.
    pub master_session_id: String,
    pub issues: Vec<String>,
    /// What its subagent's own evidence says. Whether that makes it over is
    /// core's (`devices/run-verdict.ts:subagentOver`): a pane ended over a run
    /// whose subagent is over ends no work, and its successor inherits the run.
    pub subagent: subagent_end::Evidence,
    pub boot_ended: bool,
}

/// What this box can say about the runs one project's resident master holds.
///
/// Three answers and not two. A `masters` row written before the session id
/// was recorded makes the question structurally unanswerable, and reporting
/// that as zero is what would let a stand-down end a pane holding work nobody
/// checked (ISS-1118).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Holding {
    /// The master's identity is known and no run of its is still open.
    Nothing,
    /// The master's identity is known and these runs are still open.
    These(Vec<HeldRun>),
    /// The identity could not be established, so no count is possible. Carries
    /// what it was that could not be established.
    Unknown(String),
}

/// The runs a project's master holds, from the `masters` row that names it.
pub fn holding(
    ledger: &Ledger,
    row: Option<&MasterRow>,
    this_boot: Option<&str>,
) -> Result<Holding> {
    let Some(row) = row else {
        return Ok(Holding::Unknown(
            "this box holds no ledger row for that project's master pane, so the session id its runs are keyed by is not known here".into(),
        ));
    };
    let Some(session) = row.session_id.as_deref() else {
        return Ok(Holding::Unknown(format!(
            "the ledger row for {} was written by a runner build that did not record the master's session id, so which runs that pane holds cannot be established on this box",
            row.pane_name
        )));
    };
    if let Some(why) = row.unattributed.as_deref() {
        return Ok(Holding::Unknown(format!(
            "{why}, so which runs {} holds cannot be established on this box until each ends or is read",
            row.pane_name
        )));
    }
    let mut held = Vec::new();
    let now = runner_core::agent_activity::now_ms();
    for run in ledger.runs_for_master(session)? {
        if close_loop::state(ledger, &run.run_id)?.is_closed() || ended_for_good(&run) {
            continue;
        }
        held.push(HeldRun {
            run_id: run.run_id.clone(),
            master_session_id: session.to_string(),
            issues: ledger
                .issues(&run.run_id)?
                .into_iter()
                .map(|m| m.issue_key)
                .collect(),
            subagent: subagent_end::of_run(&run, now),
            boot_ended: this_boot.is_some_and(|b| crate::recovery::boot_ended(&run.boot_id, b)),
        });
    }
    if held.is_empty() {
        Ok(Holding::Nothing)
    } else {
        Ok(Holding::These(held))
    }
}

/// A run its master closed, or one core never admitted, holds nothing while its close at core is
/// still owed: it is over by the word of who declared it. A draining master named run 179a6ee9,
/// ended and its session closed, as open (FB-1879, ISS-2284 c128). A run the box ended is still
/// sent, marked, for core to weigh by its own evidence.
fn ended_for_good(run: &runner_core::ledger::Run) -> bool {
    matches!(
        run.ended_by.as_deref(),
        Some("master" | "declare" | "run-record")
    )
}

pub fn children(ledger: &Ledger, master_session_id: &str) -> Result<Vec<Child>> {
    let mut out = Vec::new();
    for run in ledger.runs_for_master(master_session_id)? {
        let closed = close_loop::state(ledger, &run.run_id)?.is_closed();
        let leases = ledger
            .issues(&run.run_id)?
            .into_iter()
            .filter_map(|m| m.lease_returned_at);
        let closed_at = [run.session_terminal_at, run.worktree_gone_at]
            .into_iter()
            .flatten()
            .chain(leases)
            .max();
        out.push(Child {
            run_id: run.run_id,
            closed,
            closed_at,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use runner_core::ledger::{NewRun, TreeOrigin};

    fn declare(ledger: &mut Ledger, run_id: &str, boot: &str, dir: &std::path::Path) {
        ledger
            .create_run_group(NewRun {
                run_id: run_id.into(),
                project_id: "proj-1".into(),
                master_session_id: "master-1".into(),
                worktree_path: dir.join(run_id),
                boot_id: boot.into(),
                issue_keys: vec![format!("ISS-{run_id}")],
                role: None,
                requirements: Vec::new(),
                request: None,
                name: None,
                worktree_origin: TreeOrigin::Created,
                worktree_base: None,
                tree_project: None,
            })
            .unwrap();
    }

    #[test]
    fn a_run_declared_under_a_boot_the_box_rebooted_out_of_is_marked_and_one_on_this_boot_is_not() {
        let dir = std::env::temp_dir().join(format!("forge-held-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut ledger = Ledger::open(&dir.join("ledger.db")).unwrap();
        ledger
            .note_master("proj-1", "forge-master-x", None, Some("master-1"), "boot-1")
            .unwrap();
        declare(&mut ledger, "before", "boot-0", &dir);
        ledger
            .end_run(
                "before",
                "box",
                "declared under a boot this box has since rebooted out of",
            )
            .unwrap();
        declare(&mut ledger, "now", "boot-1", &dir);
        let row = ledger.master_for_project("proj-1").unwrap();

        let Holding::These(runs) = holding(&ledger, row.as_ref(), Some("boot-1")).unwrap() else {
            panic!("a master holding two open runs read as holding none");
        };
        let marks: Vec<_> = runs
            .iter()
            .map(|r| (r.run_id.as_str(), r.boot_ended))
            .collect();
        assert_eq!(marks, [("before", true), ("now", false)]);

        let Holding::These(unread) = holding(&ledger, row.as_ref(), None).unwrap() else {
            panic!("a box that cannot read its boot dropped a run");
        };
        assert!(
            unread.iter().all(|r| !r.boot_ended),
            "a box that cannot read its boot claimed one ended"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// FB-1879 (ISS-2284 c128): a run its master closed leaves the held list at once, before its
    /// close at core lands, so a draining master's drain names only runs still open.
    #[test]
    fn a_run_its_master_closed_is_held_no_longer_while_its_close_at_core_is_owed() {
        let dir = std::env::temp_dir().join(format!("forge-held-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut ledger = Ledger::open(&dir.join("ledger.db")).unwrap();
        ledger
            .note_master("proj-1", "forge-master-x", None, Some("master-1"), "boot-1")
            .unwrap();
        declare(&mut ledger, "closed", "boot-1", &dir);
        ledger.attach_session("closed", "core-session-1").unwrap();
        ledger.end_run("closed", "master", "done").unwrap();
        declare(&mut ledger, "open", "boot-1", &dir);
        let row = ledger.master_for_project("proj-1").unwrap();
        let Holding::These(runs) = holding(&ledger, row.as_ref(), Some("boot-1")).unwrap() else {
            panic!("a master holding an open run read as holding none");
        };
        let ids: Vec<_> = runs.iter().map(|r| r.run_id.as_str()).collect();
        assert_eq!(ids, ["open"], "a closed run was still held");
        ledger.end_run("open", "master", "done").unwrap();
        assert!(matches!(
            holding(&ledger, row.as_ref(), Some("boot-1")).unwrap(),
            Holding::Nothing
        ));
        std::fs::remove_dir_all(&dir).ok();
    }
}
