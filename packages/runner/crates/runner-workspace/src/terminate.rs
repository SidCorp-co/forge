//! The external way out of every state (ISS-964 criteria 32, 33).
//!
//! Four states — `incarnation` × `work` — and two verbs. `Kill` where a
//! process exists, `Abandon` where none does; which one applies follows from
//! `incarnation` and is never a caller's choice, because a caller that could
//! pick would eventually pick `Abandon` over a live agent and leave it writing
//! git into a worktree the record says is free.
//!
//! Both verbs are enforced on the RECORD. Neither asks the agent to stop and
//! neither waits for it to agree. What they do wait for is the diff: the work a
//! parked agent left is the only thing here that cannot be recreated, so the
//! preserve step runs BEFORE the worktree is released and a preserve that could
//! not be trusted refuses the whole verb rather than releasing anyway.
//!
//! What "cannot be recreated" means is the repository's answer and not a
//! remote's. `git worktree remove` takes a directory and an administrative
//! entry; it leaves every ref where it was, so work already named by a branch,
//! a tag or a remote-tracking ref survives the release whatever any remote
//! says. Reading it as a remote's answer instead needed a branch name and a
//! reachable remote, and a checkout that could supply neither was refused every
//! sweep for as long as the box lived, with the run's leases inside the refusal
//! (ISS-1188).
//!
//! And a refusal here ENDS. [`release`] gives one a window to clear in and
//! decides it when it does not: the leases go back, the run is over, and the
//! checkout stays on disk with nobody's permission to remove it. A release
//! nobody can make is a state to report once, never a thing to attempt for ever.

use std::path::Path;

use crate::close_loop::{self, CloseState, LeaseKeeper, SessionReader};
use crate::salvage;
use crate::worktree::Residence;
use runner_core::inflight::Reaped;
use runner_core::ledger::{CheckoutReturn, Incarnation, Ledger, Run, TreeOrigin};
use runner_platform::error::{Error, Result};

/// How a run's process group is stopped. A port so the verb is testable
/// without a real agent on the box.
#[async_trait::async_trait]
pub trait ProcessGroup: Send + Sync {
    async fn kill(&self, pid: u32) -> Reaped;
}

#[path = "terminate/live_subagent.rs"]
mod live_subagent;

/// The box's own process table.
pub struct SystemProcesses;

#[async_trait::async_trait]
impl ProcessGroup for SystemProcesses {
    async fn kill(&self, pid: u32) -> Reaped {
        runner_core::inflight::kill_group(pid).await
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verb {
    Kill,
    Abandon,
}

/// What forcing a run terminal actually did.
#[derive(Debug)]
pub struct Forced {
    pub verb: Verb,
    pub close: CloseState,
    /// What became of the checkout the run named.
    pub worktree: WorktreeOutcome,
    /// How the commits the checkout held were kept. `None` where there was no
    /// checkout to take back.
    pub commits: Option<Commits>,
}

/// What the release did with the path the run was declared against.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorktreeOutcome {
    /// The run's own checkout was preserved and then removed.
    Released,
    /// The run named the repository's MAIN working tree, which it never held
    /// and which has to outlive it. Nothing was preserved and nothing removed.
    MainWorkingTreeKept,
    /// Git registered no checkout at the path and none that had ever been at
    /// it, so there was nothing to preserve and nothing to remove. This used
    /// to wear `Released`, which said the release had done something it had
    /// not (ISS-1193).
    NothingRegistered,
    /// Another run the ledger holds open is in the checkout, so it was left to
    /// that run: nothing was preserved, committed or removed, and the run
    /// being released owes it back no longer.
    KeptForOpenRun { holder: String },
    /// The tree already stood when the run was declared over it, so the run never took it and
    /// gives back only its claim: nothing was preserved, committed or removed (ISS-1016).
    AdoptedKept,
    /// The tree was cut for the run but holds work nothing outside it carries, named in `why`, so
    /// it was left standing rather than removed (ISS-1016).
    KeptWithWork { why: String },
}

pub fn verb_for(run: &Run, this_boot: &str) -> Result<Verb> {
    match run.incarnation {
        Incarnation::Exited => Ok(Verb::Abandon),
        Incarnation::Live | Incarnation::Starting if run.boot_id == this_boot => Ok(Verb::Kill),
        _ => Err(Error::Other(format!(
            "run {} is `{:?}` from boot {} and this box is {} — liveness is unknown, \
             so nothing may be reclaimed; resolve the boot first",
            run.run_id, run.incarnation, run.boot_id, this_boot
        ))),
    }
}

/// What the release did about the commits the checkout held.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Commits {
    /// A ref this repository keeps already named every one of them.
    AlreadyNamed,
    /// Nothing named them, so the release wrote this ref before the checkout
    /// went. `git log <ref>` is where they are.
    NamedBy(String),
}

/// Make sure the commits in this checkout outlive it, and say how — by a ref in
/// this repository, and never by a push.
///
/// Release safety turns on whether the commits survive the checkout's removal,
/// and the repository answers that by sha on every input: `git worktree
/// remove` takes the directory, never the refs (ISS-1188). A push came first
/// here for as long as the release was read as "is it on a remote" (ISS-1050).
/// After ISS-1188 it decided nothing, and what it still did was publish: on
/// 2026-10-23 a reclaim on this box pushed a run's branch to `origin`, a
/// customer's GitLab, while reading `commits Some(AlreadyNamed)` — the work
/// was preserved before the push began (FB-273).
///
/// **Priced amnesty: commits only this box holds die with this box.** That is
/// the ISS-1050 case, and a release is not where it is answered: a run pushes
/// its own branch when its work is meant to leave the box, and a project's
/// `origin` is the customer's repository, which nothing but a run's own ship
/// step writes to. Ends at the first measured loss of a released run's commits
/// to a box that went.
async fn keep_before_release(run_id: &str, verb: Verb, worktree: &Path) -> Result<Commits> {
    match salvage::fate_of(worktree).await {
        salvage::Fate::Named => Ok(Commits::AlreadyNamed),
        salvage::Fate::NeedsARef { commits } => salvage::keep_at(worktree, run_id)
            .await
            .map(Commits::NamedBy)
            .map_err(|why| {
                Error::Other(format!(
                    "refusing to {verb:?} run {run_id}: {commits} commit(s) in {} are named by \
                     this checkout and by nothing else, and they could not be given a ref of \
                     their own ({why}) — the checkout stays, because removing it is what would \
                     lose them",
                    worktree.display()
                ))
            }),
        salvage::Fate::Kept { why } => Err(Error::Other(format!(
            "refusing to {verb:?} run {run_id}: this box cannot tell whether the commits in {} \
             are named by any ref besides this checkout's own HEAD ({why}) — the checkout stays, \
             because not knowing is not the same as knowing it is safe",
            worktree.display()
        ))),
    }
}

/// Take the directory, having established at THIS moment that the commits do
/// not need it.
///
/// The predicate is read once more here, immediately before the removal, and
/// nothing but a fresh `Named` opens the door. A checkout it now calls kept is
/// refused by name: a keep decision and a removal for one path is the failure
/// itself, not a step on the way to one — this box printed both about the same
/// two directories inside one sweep (ISS-1250) — and the way a reader tells a
/// real change of state from a contradiction is that one of them says so.
///
/// `NeedsARef` is the reading `keep_before_release`'s answer cannot cover, and
/// refusing on a stale `AlreadyNamed` is how the whole guard would have let the
/// work go: the ref that named these commits a moment ago can be deleted or
/// rewritten before this line runs, and a removal taken on the older reading
/// leaves them reachable from the directory being deleted and from nothing else
/// (consult 653841 F1). So another ref is written, and the reading has to have
/// settled on `Named` before the directory may go. Writing one rather than
/// refusing is deliberate: the commits are what must survive, and a refusal
/// here holds every lease the run took for as long as the box lives (ISS-1188).
async fn take_the_directory(
    run_id: &str,
    verb: Verb,
    repo_root: &Path,
    worktree: &Path,
    commits: &Commits,
    base: Option<&str>,
) -> Result<()> {
    let rewritten = match salvage::fate_of(worktree).await {
        salvage::Fate::Named => None,
        salvage::Fate::NeedsARef { commits } => Some((
            commits,
            salvage::keep_at(worktree, run_id).await.map_err(|why| {
                Error::Other(format!(
                    "refusing to {verb:?} run {run_id}: {commits} commit(s) in {} are named by \
                     this checkout and by nothing else at the moment its removal was reached, \
                     and they could not be given a ref of their own ({why}) — the checkout stays, \
                     because removing it is what would lose them",
                    worktree.display()
                ))
            })?,
        )),
        salvage::Fate::Kept { why } => {
            return Err(Error::Other(format!(
                "refusing to {verb:?} run {run_id}: this box keeps {} ({why}) and was about to \
                 remove it in the same breath — a keep and a removal for one path is the failure, \
                 not a step",
                worktree.display()
            )))
        }
    };
    if let Some((at_risk, name)) = &rewritten {
        if salvage::fate_of(worktree).await != salvage::Fate::Named {
            return Err(Error::Other(format!(
                "refusing to {verb:?} run {run_id}: {at_risk} commit(s) in {} were given {name}, \
                 and this repository still does not name them from a ref that outlives the \
                 directory — the checkout stays",
                worktree.display()
            )));
        }
    }
    // The same reading the release kept on, taken once more at the removal: a file written or a
    // commit made since is work this directory alone carries, and it stays (ISS-1016).
    if let Some(work) = salvage::work_only_here(worktree, base).await {
        return Err(Error::Other(format!(
            "refusing to {verb:?} run {run_id}: {} came to hold work nothing outside it carries by \
             the moment its removal was reached ({work}) — the checkout stays",
            worktree.display()
        )));
    }
    let why = match (&rewritten, commits) {
        (Some((at_risk, name)), _) => format!(
            "run {run_id} is over and the ref its release wrote no longer named the work, so \
             {at_risk} commit(s) at its HEAD were given {name} before this"
        ),
        (None, Commits::AlreadyNamed) => match salvage::named_by(worktree).await {
            Some(name) => format!(
                "run {run_id} is over and every commit at its HEAD is already named by {name}, \
                 which this repository keeps"
            ),
            None => format!(
                "run {run_id} is over and every commit at its HEAD is already named by a ref this \
                 repository keeps, though git would not say which"
            ),
        },
        (None, Commits::NamedBy(name)) => format!(
            "run {run_id} is over and the commits at its HEAD were given {name} first, which \
             outlives the directory"
        ),
    };
    crate::worktree::remove_at(&repo_root.to_string_lossy(), worktree, &why).await
}

/// A run other than `run_id` that is still OPEN on `worktree` — not ended,
/// its session not over, and owing the checkout back — by any spelling of the
/// path that resolves alike.
///
/// Read off the rows the sweep keeps a checkout for (`Ledger::held_worktrees`)
/// and narrowed to the open ones. That set also carries ENDED runs whose
/// release was decided terminal, and an ended run is working in nothing:
/// reading one as a holder made two ended runs on adminhub-api's iss-71,
/// f9f1b4ce and ab6b6f8e, each refuse its release naming the other, for ever,
/// with that project's master unable to declare a run until they cleared.
fn open_holder(ledger: &Ledger, run_id: &str, worktree: &Path) -> Result<Option<String>> {
    let here = worktree.canonicalize().ok();
    for (path, holder) in ledger.held_worktrees()? {
        if holder == run_id
            || !(path == worktree || here.is_some() && path.canonicalize().ok() == here)
        {
            continue;
        }
        let open = ledger.run(&holder)?.is_some_and(|r| {
            r.ended_by.is_none() && r.session_terminal_at.is_none() && r.released_as.is_none()
        });
        if open {
            return Ok(Some(holder));
        }
    }
    Ok(None)
}

/// What this release may do about the path the run names.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Held {
    /// A linked checkout this run took from the pool and owes back. Preserve
    /// it, then remove it.
    Ours,
    /// The repository's own MAIN working tree. The run never took it from the
    /// pool, so there is nothing to preserve and nothing to remove, and it has
    /// to outlive the run (ISS-1183).
    MainWorkingTree,
    /// Git registers no checkout at the path and none that was ever at it.
    /// There is nothing here to release.
    Nothing,
}

/// Read git's answer about the path, or refuse the verb by name.
///
/// Five of the nine readings refuse, and each refuses for the same reason in
/// a different shape: this box has not established that the checkout is gone,
/// and releasing on an unestablished fact is what writes a ledger row nobody
/// can trust. A refusal costs an operator one `forge-runner run release`; the
/// alternative cost three runs on sid-xeon-1 a record saying their work had
/// been given back while it sat on disk under a new path (ISS-1193).
///
/// None of them loops: a refusal is given a window and then decided (ISS-1188).
fn held_checkout(residence: &Residence, verb: Verb, run_id: &str, path: &Path) -> Result<Held> {
    match residence {
        Residence::MainWorkingTree => Ok(Held::MainWorkingTree),
        Residence::Linked | Residence::NotAWorktree => Ok(Held::Ours),
        Residence::Gone => Ok(Held::Nothing),
        // Everything past this point reads the checkout at its path — its
        // branch, its dirt, what work only it carries — and every one of those
        // readings would be the enclosing checkout's (ISS-1250, judge j3).
        Residence::Enclosed(top) => Err(Error::Other(format!(
            "refusing to {verb:?} run {run_id}: {} stands, but it is no checkout of its own — \
             git, asked at the path, answers for the enclosing checkout {}, so anything read, \
             preserved or pushed from it would be that checkout's. Nothing was preserved, pushed \
             or removed; a directory reads this way partway through a removal, where a \
             checkout's `.git` file is missing, or where it was never a checkout",
            path.display(),
            top.display()
        ))),
        Residence::MovedTo(now_at) => Err(Error::Other(format!(
            "refusing to {verb:?} run {run_id}: git still registers this run's checkout, moved \
             to {} — the ledger names {}, which holds nothing. Nothing was preserved and \
             nothing removed; point the run at the new path or move the checkout back",
            now_at.display(),
            path.display()
        ))),
        Residence::RegisteredButMissing(registered) => Err(Error::Other(format!(
            "refusing to {verb:?} run {run_id}: git still registers this run's checkout at {}, \
             and that directory is not there — the ledger names {}. Nothing on this box removed \
             it, so what the checkout held cannot be examined; `git worktree prune` in the \
             repository is the operator's decision to make, not this release's",
            registered.display(),
            path.display()
        ))),
        Residence::Ambiguous(candidates) => Err(Error::Other(format!(
            "refusing to {verb:?} run {run_id}: {} holds nothing and git registers {} worktrees \
             that could be this run's ({}) — a basename is not an identity once two checkouts \
             share one, and releasing on the wrong one of them is what this refusal is for",
            path.display(),
            candidates.len(),
            candidates
                .iter()
                .map(|p| p.display().to_string())
                .collect::<Vec<_>>()
                .join(", ")
        ))),
        Residence::Unknown(why) => Err(Error::Other(format!(
            "refusing to {verb:?} run {run_id}: this box could not ask git about {} ({why}) — \
             the checkout stays, because not knowing is not the same as knowing it is safe",
            path.display()
        ))),
    }
}

/// Leave the checkout to another run the ledger holds OPEN in it, and answer
/// which run that is, or `None` where no open run is in it.
///
/// Before ISS-1378 the release of one run removed the tree a second, unended
/// run held, between two of its agent's commands (runs b229ea3b and
/// a8401d85). The checkout is that run's now: this release leaves it standing,
/// salvages, commits and pushes nothing from it, and records the run as owing
/// it back no longer, so the open run's own release is the one that preserves
/// and removes it. Refusing instead held this run's release until the other
/// ended, and an ENDED holder never does (`open_holder`).
fn leave_to_an_open_holder(
    ledger: &Ledger,
    run_id: &str,
    held: Held,
    worktree: &Path,
) -> Result<Option<String>> {
    if held != Held::Ours {
        return Ok(None);
    }
    let Some(holder) = open_holder(ledger, run_id, worktree)? else {
        return Ok(None);
    };
    ledger.mark_checkout_returned_observed(run_id, CheckoutReturn::KeptForOpenRun)?;
    tracing::info!(
        "[release] run={run_id}: run {holder} is open in {}, so the checkout is left standing \
         for it — nothing was preserved, committed or removed",
        worktree.display()
    );
    Ok(Some(holder))
}

pub async fn force_terminal(
    ledger: &mut Ledger,
    run_id: &str,
    what: Forcing<'_>,
    ports: Ports<'_>,
) -> Result<Forced> {
    let Some(run) = ledger.run(run_id)? else {
        return Err(Error::Other(format!("run {run_id} is not in this ledger")));
    };
    let verb = verb_for(&run, what.this_boot)?;

    if verb == Verb::Kill {
        if let Some(pid) = run.pid {
            ports.procs.kill(pid).await;
        }
    }

    let worktree = Path::new(&run.worktree_path);

    // What is at the path is git's answer and never the filesystem's, asked
    // before anything here is touched. A run declared against the repository's
    // OWN checkout never took a worktree from the pool, so it has none to
    // preserve and none to give back (ISS-1183); a path that does not resolve
    // is a question about where the checkout went and not an answer that it is
    // gone (ISS-1193). Both used to be read off `exists()`, one of them
    // wrongly, and the wrong one skipped the work guard below on its way
    // past.
    let held = held_checkout(
        &crate::worktree::residence_of(what.repo_root, worktree).await,
        verb,
        run_id,
        worktree,
    )?;

    // A tree that stood before the run was declared over it is its adopter's: the run borrowed it
    // and gives back only its claim. Asked before anything below can touch the tree — the
    // live-subagent refusal, a holder, the commit guard and the removal all treat it as the run's
    // own (FB-522: a master's batch tree, removed by the release of a run declared over it).
    let adopted = held == Held::Ours && run.worktree_origin == TreeOrigin::Adopted;
    if adopted {
        ledger.mark_checkout_returned_observed(run_id, CheckoutReturn::AdoptedKept)?;
        tracing::info!(
            "[release] run={run_id}: {} already stood when this run was declared over it, so the \
             run gives back its claim and leaves the tree, its branch and its files as they were \
             — nothing was preserved, committed or removed",
            worktree.display()
        );
    }

    // A subagent at work in the checkout, which the reading of who lives in it
    // cannot see (FB-273). Asked before anything is read or removed in the tree,
    // and refused as a live agent so the release is retried while it works and
    // never decided.
    if held == Held::Ours && !adopted {
        let now_ms = runner_core::agent_activity::now_ms();
        if let Some(why) = live_subagent::working_subagent(&run, ports.hosts, now_ms) {
            return Err(Error::AgentInTree(format!(
                "refusing to {verb:?} run {run_id}: {} — {why}",
                worktree.display()
            )));
        }
    }

    let kept_for = match adopted {
        true => None,
        false => leave_to_an_open_holder(ledger, run_id, held, worktree)?,
    };

    // A tree cut for the run is the run's to give back, but never with work in it that has not
    // landed: uncommitted files, or commits whose change the base it was cut from does not hold. That tree is kept and named,
    // and the run is over without it, so its leases still come back (ISS-1016). It used to be
    // committed onto its branch as `wip(salvage)` and removed.
    let mut commits = None;
    let mut kept_with_work = None;
    if held == Held::Ours && !adopted && kept_for.is_none() {
        let base = run.worktree_base.as_deref();
        match salvage::work_only_here(worktree, base).await {
            Some(why) => {
                ledger.mark_checkout_returned_observed(run_id, CheckoutReturn::KeptWithWork)?;
                tracing::warn!(
                    "[release] run={run_id}: {} was cut for this run and is kept, not removed — \
                     {why}. The run is over and gives it back to nobody; remove it with `git \
                     worktree remove` once nothing in it is wanted",
                    worktree.display()
                );
                kept_with_work = Some(why);
            }
            None => {
                let kept = keep_before_release(run_id, verb, worktree).await?;
                take_the_directory(run_id, verb, what.repo_root, worktree, &kept, base).await?;
                commits = Some(kept);
            }
        }
    }

    let close = close_loop::close(
        ledger,
        run_id,
        Some(what.repo_root),
        ports.sessions,
        ports.leases,
    )
    .await?;
    if close.is_closed() {
        ledger.end_run(run_id, what.by, what.reason)?;
    }
    Ok(Forced {
        verb,
        close,
        worktree: match (held, adopted, kept_for, kept_with_work) {
            (Held::Ours, true, _, _) => WorktreeOutcome::AdoptedKept,
            (Held::Ours, false, Some(holder), _) => WorktreeOutcome::KeptForOpenRun { holder },
            (Held::Ours, false, None, Some(why)) => WorktreeOutcome::KeptWithWork { why },
            (Held::Ours, false, None, None) => WorktreeOutcome::Released,
            (Held::MainWorkingTree, ..) => WorktreeOutcome::MainWorkingTreeKept,
            (Held::Nothing, ..) => WorktreeOutcome::NothingRegistered,
        },
        commits,
    })
}

/// How long one refusal may stand before it is decided rather than retried.
///
/// Five minutes is about fifteen sweeps: long enough for a git lock, a slow
/// remote or a core that is not answering to clear on its own, and short enough
/// that the issues this run holds are not out of every queue on the box for
/// longer than somebody would notice. It is priced deliberately: a refusal that
/// WOULD have cleared at six minutes is decided at five and costs an operator
/// one `run release`, where the same refusal left to retry costs every issue
/// the run holds for as long as the box lives.
pub const RELEASE_GRACE_SECS: i64 = 5 * 60;

/// How many attempts one refusal may take before it is decided, whatever the
/// clock says.
///
/// The window above is wall-clock, and a wall clock moves both ways. One
/// correction is handled where the stamp is written; a box correcting itself
/// backwards over and over — a bad RTC, a hypervisor resuming a snapshot — can
/// hold any deadline off for as long as it keeps doing it, which is this
/// issue's own defect with a different input. A count cannot be corrected. The
/// two bounds are `or`: whichever is reached first decides, so a normal box is
/// decided by the window and a box whose clock cannot be trusted is still
/// decided.
pub const RELEASE_ATTEMPT_BOUND: i64 = 15;

/// What one attempt at releasing a finished run came to.
#[derive(Debug)]
pub enum Release {
    /// The checkout is back and the run is closed.
    Done(Box<Forced>),
    /// Refused, and the refusal is young enough that the next sweep tries
    /// again. `first` is true on the one attempt that opened this streak.
    Refusing {
        why: String,
        first: bool,
        /// The refusal is a live agent in the checkout, which no window
        /// decides: it is retried for as long as that agent lives.
        while_its_agent_lives: bool,
    },
    /// Refused for longer than any retry can help. The leases are back, the run
    /// is over, and the checkout is still on disk with nobody's permission to
    /// remove it.
    Terminal {
        why: String,
        /// What ended it: the window, or the attempt bound on a box whose clock
        /// could not be trusted to reach the window.
        after: Decided,
        close: CloseState,
    },
}

/// Which bound decided a refusal, in the words a journal line needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decided {
    /// It stood for the whole window.
    ByTheWindow { standing_secs: i64 },
    /// It was taken this many times, which no clock correction can undo.
    ByTheAttempts { attempts: i64 },
}

/// One attempt at releasing a finished run, and the decision about the refusal
/// if there is one.
///
/// [`force_terminal`] answers `Err` for a refusal and says nothing about
/// whether trying again could ever help. Every caller there was retried on the
/// next sweep, so a refusal whose inputs never change was taken every twenty
/// seconds for as long as the box lived, and the run's leases — which are
/// returned by the close loop at the END of a release that got through — never
/// came back (ISS-1188). This is where that ends: a refusal is given a window,
/// and one still standing at the end of it is decided.
///
/// The decision is NOT that the checkout was released. Nothing stamps
/// `worktree_gone_at`, because the checkout really is still there, and a ledger
/// that said otherwise would be lying about the one thing this verb exists to
/// keep honest.
///
/// `now_secs` is the caller's clock, which on a box is the wall clock and can
/// move either way. What that does to the window is `note_release_refusal`'s
/// own documentation; the short of it is that the window always ends, and a
/// correction can only make it end sooner.
pub async fn release(
    ledger: &mut Ledger,
    run_id: &str,
    what: Forcing<'_>,
    ports: Ports<'_>,
    now_secs: i64,
) -> Result<Release> {
    match force_terminal(ledger, run_id, what, ports).await {
        Ok(forced) => {
            ledger.forget_release_refusal(run_id)?;
            Ok(Release::Done(Box::new(forced)))
        }
        Err(e) => {
            let why = e.to_string();
            let refusal = ledger.note_release_refusal(run_id, &why, now_secs)?;
            let standing_secs = now_secs - refusal.since;
            let Some(after) = decided(&e, standing_secs, refusal.attempts) else {
                return Ok(Release::Refusing {
                    why,
                    first: refusal.opened_the_streak,
                    while_its_agent_lives: matches!(e, Error::AgentInTree(_)),
                });
            };
            // The leases first and the decision second: a run ended over a
            // refusal whose leases were never asked for is the defect wearing
            // a terminal state.
            let close = close_loop::close(
                ledger,
                run_id,
                Some(what.repo_root),
                ports.sessions,
                ports.leases,
            )
            .await?;
            ledger.conclude_release_refusal(run_id, now_secs, what.by, &why)?;
            Ok(Release::Terminal { why, after, close })
        }
    }
}

/// Which bound decides a refusal `refused` that has stood `standing_secs`
/// over `attempts` attempts, or none while it is retried.
///
/// A live agent's process in the checkout is never decided (ISS-1390). Decided
/// at the window, it was concluded as permanent: `Ledger::held_worktrees` then
/// kept the tree from the sweep and only a hand `run release` moved it. The
/// cause ends when the agent does, so the release is retried until then. The
/// price: the run's leases stay out while an agent lives in its checkout, and
/// the first refusal's line names its pid so somebody can end one that never
/// leaves.
fn decided(refused: &Error, standing_secs: i64, attempts: i64) -> Option<Decided> {
    if matches!(refused, Error::AgentInTree(_)) {
        return None;
    }
    if standing_secs >= RELEASE_GRACE_SECS {
        Some(Decided::ByTheWindow { standing_secs })
    } else if attempts >= RELEASE_ATTEMPT_BOUND {
        Some(Decided::ByTheAttempts { attempts })
    } else {
        None
    }
}

/// Re-arm, once, every release a build before this one gave up on under a rule
/// this one no longer has, and answer how many. Called at a daemon start: an
/// update is a start, and a release given up on is one no sweep selects, so
/// nothing else would ever read these rows under today's rule
/// (`Ledger::rearm_retired_holder_refusals`). Each is named, with the run its
/// refusal said held the checkout and what that run is now.
pub fn rearm_at_start(ledger: &mut Ledger, now_secs: i64) -> Result<usize> {
    let rearmed = ledger.rearm_retired_holder_refusals(now_secs)?;
    for r in &rearmed {
        let holder = match r.holder.as_deref() {
            Some(holder) => {
                let now = match ledger.run(holder)? {
                    None => "is no longer in this ledger",
                    Some(h) if h.ended_by.is_some() || h.session_terminal_at.is_some() => {
                        "has ended"
                    }
                    Some(_) => "is still open, so the release will leave the checkout to it",
                };
                format!("run {holder}, which {now}")
            }
            None => "a run its words do not name".to_string(),
        };
        tracing::info!(
            "[release] run={}: its release was given up on because {holder} held the same \
             checkout, a rule this build no longer has — re-armed once, so the next sweep \
             releases it under the current rule. It was refused with: {}",
            r.run_id,
            r.refusal
        );
    }
    Ok(rearmed.len())
}

/// What is being forced, and by whom.
#[derive(Clone, Copy)]
pub struct Forcing<'a> {
    pub this_boot: &'a str,
    pub repo_root: &'a Path,
    pub base_branch: Option<&'a str>,
    pub by: &'a str,
    pub reason: &'a str,
}

/// The outside world this verb reaches through.
#[derive(Clone, Copy)]
pub struct Ports<'a> {
    pub procs: &'a dyn ProcessGroup,
    pub sessions: &'a dyn SessionReader,
    pub leases: &'a dyn LeaseKeeper,
    /// The process table a subagent's host is read from (`subagent_host`).
    pub hosts: &'a dyn runner_platform::subagent_host::Hosts,
}

#[cfg(test)]
mod decided_tests {
    use super::*;

    /// ISS-1390: a refusal whose cause is a live agent in the checkout is
    /// retried for as long as the agent lives, whatever the window or the
    /// attempts say, and every other refusal is still decided by them.
    #[test]
    fn a_live_agents_refusal_is_never_decided_and_any_other_still_is() {
        let past = (RELEASE_GRACE_SECS, RELEASE_ATTEMPT_BOUND);
        let agent = Error::AgentInTree("a live agent".into());
        let other = Error::Other("a lock".into());
        assert_eq!(decided(&agent, past.0, past.1), None);
        assert_eq!(decided(&agent, 10 * RELEASE_GRACE_SECS, 1), None);
        assert_eq!(
            decided(&other, past.0, 1),
            Some(Decided::ByTheWindow {
                standing_secs: past.0
            })
        );
        assert_eq!(
            decided(&other, 0, past.1),
            Some(Decided::ByTheAttempts { attempts: past.1 })
        );
        assert_eq!(decided(&other, past.0 - 1, past.1 - 1), None);
    }
}

/// A release over a checkout other runs share — open or ended — against a
/// real repository.
#[cfg(test)]
mod holder_tests {
    use super::*;
    use runner_core::ledger::NewRun;
    use std::path::PathBuf;

    struct Procs;
    #[async_trait::async_trait]
    impl ProcessGroup for Procs {
        async fn kill(&self, _pid: u32) -> Reaped {
            Reaped::NotFound
        }
    }
    struct World;
    #[async_trait::async_trait]
    impl SessionReader for World {
        async fn is_terminal(&self, _id: &str) -> Result<bool> {
            Ok(true)
        }
    }
    #[async_trait::async_trait]
    impl LeaseKeeper for World {
        async fn release(&self, _p: Option<&str>, _s: Option<&str>, _k: &str) -> Result<()> {
            Ok(())
        }
        async fn is_returned(&self, _p: Option<&str>, _s: Option<&str>, _k: &str) -> Result<bool> {
            Ok(true)
        }
    }

    async fn git(dir: &Path, args: &[&str]) {
        let out = tokio::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .await
            .unwrap();
        assert!(out.status.success(), "git {args:?}: {out:?}");
    }

    /// A repository with one clean linked checkout, and a ledger.
    async fn a_repo(tag: &str) -> (PathBuf, PathBuf, Ledger) {
        let root = std::env::temp_dir().join(format!(
            "forge-{tag}-{}-{}",
            std::process::id(),
            runner_core::agent_activity::now_ms()
        ));
        std::fs::create_dir_all(&root).unwrap();
        git(&root, &["init", "-q", "-b", "main"]).await;
        git(&root, &["config", "user.email", "t@t"]).await;
        git(&root, &["config", "user.name", "t"]).await;
        std::fs::write(root.join("a.txt"), "a").unwrap();
        git(&root, &["add", "a.txt"]).await;
        git(&root, &["commit", "-q", "-m", "a"]).await;
        let wt = root.join(".worktrees/iss-964");
        git(
            &root,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "iss-964",
                &wt.to_string_lossy(),
            ],
        )
        .await;
        let led = Ledger::open(&root.join("ledger.db")).unwrap();
        (root, wt, led)
    }

    fn declare(led: &mut Ledger, run_id: &str, master: &str, key: &str, wt: &Path) {
        led.create_run_group(NewRun {
            run_id: run_id.into(),
            project_id: "proj-1".into(),
            master_session_id: master.into(),
            worktree_path: wt.to_path_buf(),
            boot_id: "boot-1".into(),
            issue_keys: vec![key.into()],
            role: None,
            requirements: Vec::new(),
            request: None,
            name: None,
            worktree_origin: runner_core::ledger::TreeOrigin::Created,
            worktree_base: Some("main".into()),
            tree_project: None,
        })
        .unwrap();
    }

    fn forcing(root: &Path) -> Forcing<'_> {
        Forcing {
            this_boot: "boot-1",
            repo_root: root,
            base_branch: Some("main"),
            by: "recovery",
            reason: "test",
        }
    }

    fn ports<'a>(hosts: &'a runner_platform::subagent_host::ProcHosts) -> Ports<'a> {
        Ports {
            procs: &Procs,
            sessions: &World,
            leases: &World,
            hosts,
        }
    }

    /// adminhub-api's iss-71, 2026-10-29: f9f1b4ce's release was decided
    /// terminal over ab6b6f8e while that run was open, and once ab6b6f8e had
    /// ended too each named the other, for ever, with judge 2e7c4d48 live in
    /// the tree. An ended run holds nothing another release must wait for;
    /// the open one does, and the release leaves the checkout to it with its
    /// work untouched (ISS-1378: b229ea3b's release took the tree a8401d85
    /// held). Once that run ends too, its own release takes the tree.
    #[tokio::test]
    async fn ended_runs_on_one_tree_never_wait_on_each_other_and_leave_it_to_the_open_one() {
        let (root, wt, mut led) = a_repo("ended-pair-live-third").await;
        declare(&mut led, "run-1", "master-1", "ISS-71", &wt);
        led.end_run("run-1", "master", "declared before its tree")
            .unwrap();
        led.conclude_release_refusal("run-1", 1, "recovery", "another run held it")
            .unwrap();
        declare(&mut led, "run-2", "master-1", "ISS-71", &wt);
        led.end_run("run-2", "master", "the master said so")
            .unwrap();
        declare(&mut led, "run-3", "master-1", "ISS-71", &wt);
        std::fs::write(wt.join("judging.txt"), "run-3 at work").unwrap();
        let hosts = runner_platform::subagent_host::ProcHosts::system();

        for ended in ["run-2", "run-1"] {
            let forced = force_terminal(&mut led, ended, forcing(&root), ports(&hosts))
                .await
                .unwrap_or_else(|e| panic!("{ended} refused: {e}"));
            assert!(
                wt.exists(),
                "{ended}'s release removed the tree run-3 is open in"
            );
            assert!(forced.commits.is_none(), "{forced:?}");
            assert_eq!(
                format!("{:?}", forced.worktree),
                "KeptForOpenRun { holder: \"run-3\" }"
            );
            assert!(forced.close.is_closed(), "{ended}: {:?}", forced.close);
            let row = led.run(ended).unwrap().unwrap();
            assert_eq!(row.released_as.as_deref(), Some("kept_for_open_run"));
            assert_eq!(row.worktree_gone_at, None, "the tree is standing");
        }
        let status = tokio::process::Command::new("git")
            .args(["status", "--porcelain"])
            .current_dir(&wt)
            .output()
            .await
            .unwrap();
        assert_eq!(
            String::from_utf8_lossy(&status.stdout),
            "?? judging.txt\n",
            "run-3's work was salvaged or committed under it"
        );
        std::fs::remove_file(wt.join("judging.txt")).unwrap();

        led.end_run("run-3", "master", "judged").unwrap();
        let forced = force_terminal(&mut led, "run-3", forcing(&root), ports(&hosts))
            .await
            .expect("no open run holds it now");
        assert_eq!(format!("{:?}", forced.worktree), "Released");
        assert!(!wt.exists(), "the last holder's release takes the tree");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The same pair with nobody open in the tree, its change landed on `main` as another commit:
    /// the first release takes it by the ordinary rules — its own commit named before it goes —
    /// and the second finds nothing registered.
    #[tokio::test]
    async fn ended_runs_with_no_open_holder_release_by_the_ordinary_rules() {
        let (root, wt, mut led) = a_repo("ended-pair-alone").await;
        std::fs::write(wt.join("b.txt"), "b").unwrap();
        git(&wt, &["add", "b.txt"]).await;
        git(&wt, &["commit", "-q", "-m", "b"]).await;
        // The change lands on `main`, moved on since, as a commit of its own, so only the checkout
        // names this one.
        std::fs::write(root.join("x.txt"), "x").unwrap();
        git(&root, &["add", "x.txt"]).await;
        git(&root, &["commit", "-q", "-m", "x"]).await;
        git(&root, &["cherry-pick", "iss-964"]).await;
        git(&wt, &["checkout", "-q", "--detach"]).await;
        git(&root, &["branch", "-q", "-D", "iss-964"]).await;
        declare(&mut led, "run-1", "master-1", "ISS-71", &wt);
        led.end_run("run-1", "master", "done").unwrap();
        led.conclude_release_refusal("run-1", 1, "recovery", "another run held it")
            .unwrap();
        declare(&mut led, "run-2", "master-1", "ISS-71", &wt);
        led.end_run("run-2", "master", "done").unwrap();
        let hosts = runner_platform::subagent_host::ProcHosts::system();

        let forced = force_terminal(&mut led, "run-2", forcing(&root), ports(&hosts))
            .await
            .expect("no open run holds it, so the ordinary release runs");
        assert_eq!(format!("{:?}", forced.worktree), "Released");
        assert!(!wt.exists(), "the ordinary release removes the tree");
        let Some(Commits::NamedBy(kept)) = forced.commits else {
            panic!("the commit only the checkout named was not given a ref: {forced:?}");
        };
        assert_eq!(
            led.run("run-2").unwrap().unwrap().released_as.as_deref(),
            Some("gone")
        );
        git(&root, &["rev-parse", "--verify", "-q", &kept]).await;

        let forced = force_terminal(&mut led, "run-1", forcing(&root), ports(&hosts))
            .await
            .expect("the tree is gone, so there is nothing left to wait on");
        assert_eq!(format!("{:?}", forced.worktree), "NothingRegistered");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Give `run_id` up on the refusal a build before 8b3c69ff0 wrote when
    /// `holder` was on the same tree, as that build decided it.
    fn refused_under_the_old_rule(led: &mut Ledger, run_id: &str, holder: &str, wt: &Path) {
        let why = format!(
            "refusing to Abandon run {run_id}: run {holder} still holds {} in the ledger, so the \
             checkout stays for it, as the sweep keeps it — nothing was preserved, pushed or removed",
            wt.display()
        );
        led.note_release_refusal(run_id, &why, 100).unwrap();
        led.conclude_release_refusal(run_id, 400, "recovery", &why)
            .unwrap();
        led.mark_session_terminal_observed(run_id).unwrap();
        led.mark_lease_returned_observed(run_id, "ISS-71").unwrap();
    }

    /// adminhub-fe and four more projects, 2026-10-29: 25 ended runs stayed
    /// given up on under the rule 8b3c69ff0 retired, because no sweep retries a
    /// release given up on and nothing re-read them once the build changed. A
    /// daemon start re-arms each once, and the sweep then releases both.
    #[tokio::test]
    async fn a_start_re_arms_releases_given_up_on_under_the_old_holder_rule_once() {
        let (root, wt, mut led) = a_repo("rearm-at-start").await;
        declare(&mut led, "run-1", "master-1", "ISS-71", &wt);
        led.end_run("run-1", "master", "done").unwrap();
        declare(&mut led, "run-2", "master-1", "ISS-71", &wt);
        led.end_run("run-2", "master", "done").unwrap();
        refused_under_the_old_rule(&mut led, "run-1", "run-2", &wt);
        refused_under_the_old_rule(&mut led, "run-2", "run-1", &wt);
        let swept = |led: &Ledger| {
            led.unclosed_runs()
                .unwrap()
                .into_iter()
                .map(|r| r.run_id)
                .collect::<Vec<_>>()
        };
        assert!(swept(&led).is_empty(), "the sweep already retries them");

        assert_eq!(rearm_at_start(&mut led, 500).unwrap(), 2);
        assert_eq!(swept(&led), ["run-1", "run-2"], "re-armed, not retried");
        assert_eq!(rearm_at_start(&mut led, 600).unwrap(), 0, "re-armed twice");
        assert_eq!(led.rearmed_release_refusals().unwrap(), 2);

        let hosts = runner_platform::subagent_host::ProcHosts::system();
        for run in ["run-1", "run-2"] {
            let done = release(&mut led, run, forcing(&root), ports(&hosts), 700)
                .await
                .unwrap();
            assert!(matches!(done, Release::Done(_)), "{run}: {done:?}");
        }
        assert!(!wt.exists(), "the tree nobody holds is still on disk");
        assert!(swept(&led).is_empty(), "the sweep still owes them");
        assert_eq!(led.rearmed_release_refusals().unwrap(), 2);
        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
#[path = "terminate/reclaim_tests.rs"]
mod reclaim_tests;
