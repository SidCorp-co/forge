//! A placement whose spawn fails is a named failure, retried with growing waits and a bound
//! (ISS-2234): `claude --bg` died `Argument list too long (os error 7)` on every sweep for hours,
//! each time re-placed about three minutes later, and `master status` said only `pane gone`.

use super::*;
use runner_workspace::bg_session::resident::still_running_pid;

/// Failed starts in a row after which none is tried again until this daemon restarts.
// six: waits of 1, 2, 4, 8 and 16 minutes pass before the sixth attempt, so a transient fault (a
// service restarting, a full disk being cleared) gets half an hour to heal, and a fault that does
// not heal stops being retried within the hour instead of at the 43rd attempt
pub(crate) const SPAWN_ATTEMPTS_MAX: u32 = 6;
const WAIT_BASE_SECS: i64 = 60;
const WAIT_CAP_SECS: i64 = 30 * 60;

#[derive(Clone, PartialEq, Eq, Debug)]
pub(crate) struct SpawnFailure {
    pub(crate) slug: String,
    pub(crate) name: String,
    pub(crate) kind: String,
    pub(crate) attempts: u32,
    pub(crate) first_at: i64,
    pub(crate) last_at: i64,
    pub(crate) detail: String,
    pub(crate) held: Option<Holder>,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub(crate) struct Holder {
    pub(crate) pid: u32,
    pub(crate) start: Option<String>,
    pub(crate) refused: u32,
}

impl Holder {
    fn gone(&self) -> bool {
        self.start.is_none() || runner_platform::proc::start_ticks(self.pid) != self.start
    }
}

impl SpawnFailure {
    pub(crate) fn stopped(&self) -> bool {
        self.attempts >= SPAWN_ATTEMPTS_MAX
    }

    /// The unix second before which no start is tried; `None` once stopped.
    pub(crate) fn next_at(&self) -> Option<i64> {
        (!self.stopped()).then(|| self.last_at + wait_after(self.attempts))
    }

    fn lift_gone_holder(&mut self) -> Option<Holder> {
        if !self.held.as_ref()?.gone() {
            return None;
        }
        let h = self.held.take()?;
        self.attempts = self.attempts.saturating_sub(h.refused);
        Some(h)
    }

    fn lifted_by(&self) -> String {
        match &self.held {
            Some(h) => format!(
                "process {} is gone or this runner daemon is restarted",
                h.pid
            ),
            None => "this runner daemon is restarted".into(),
        }
    }

    pub(crate) fn exit(&self) -> runner_core::pane_exit::Exit {
        runner_core::pane_exit::Exit::SpawnFailed {
            error_kind: self.kind.clone(),
            attempts: self.attempts,
            first_at: self.first_at,
            next_at: self.next_at(),
            stopped: self.stopped(),
            detail: self.detail.clone(),
        }
    }
}

/// The wait after the `attempts`-th failed start: 1, 2, 4, 8, 16 minutes, capped at 30.
pub(crate) fn wait_after(attempts: u32) -> i64 {
    let doublings = attempts.saturating_sub(1).min(16);
    (WAIT_BASE_SECS << doublings).min(WAIT_CAP_SECS)
}

/// The io error kind a spawn refusal names (`launch::output` writes `(io error kind: <Kind>)`).
pub(crate) fn kind_of(detail: &str) -> String {
    detail
        .split_once("io error kind: ")
        .and_then(|(_, rest)| rest.split(|c: char| !c.is_alphanumeric()).next())
        .filter(|k| !k.is_empty())
        .unwrap_or("StartRefused")
        .to_string()
}

/// What this sweep may do about a start.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Gate {
    Go,
    Wait(SpawnFailure),
    Stopped(SpawnFailure),
}

fn lift_gone_holders(reg: &mut Registry) {
    reg.spawn_failed.retain(|_, f| {
        let Some(h) = f.lift_gone_holder() else {
            return true;
        };
        tracing::info!(
            "[master] {}: process {} that refused {} start(s) of {} while it still ran is gone, so those refusals no longer count toward the start bound ({} other failed start(s) stand)",
            f.slug, h.pid, h.refused, f.name, f.attempts
        );
        f.attempts > 0
    });
}

impl Masters {
    pub(crate) fn spawn_gate(&self, project_id: &str, now: i64) -> Gate {
        let mut reg = self.0.lock().expect("masters poisoned");
        lift_gone_holders(&mut reg);
        match reg.spawn_failed.get(project_id) {
            None => Gate::Go,
            Some(f) if f.stopped() => Gate::Stopped(f.clone()),
            Some(f) if f.next_at().is_some_and(|at| now < at) => Gate::Wait(f.clone()),
            Some(_) => Gate::Go,
        }
    }

    /// Count one failed start; the failure as it stands now.
    pub(crate) fn note_spawn_failed(
        &self,
        project_id: &str,
        slug: &str,
        name: &str,
        detail: &str,
        now: i64,
    ) -> SpawnFailure {
        let mut reg = self.0.lock().expect("masters poisoned");
        let kind = kind_of(detail);
        let holder = still_running_pid(detail).map(|pid| Holder {
            pid,
            start: runner_platform::proc::start_ticks(pid),
            refused: 1,
        });
        let entry = reg
            .spawn_failed
            .entry(project_id.to_string())
            .and_modify(|f| {
                f.attempts += 1;
                f.slug = slug.to_string();
                f.name = name.to_string();
                f.last_at = now;
                f.kind = kind.clone();
                f.detail = detail.to_string();
                if let Some(h) = &holder {
                    let before = f.held.as_ref().map_or(0, |was| was.refused);
                    f.held = Some(Holder {
                        refused: before + 1,
                        ..h.clone()
                    });
                }
            })
            .or_insert_with(|| SpawnFailure {
                slug: slug.to_string(),
                name: name.to_string(),
                kind,
                attempts: 1,
                first_at: now,
                last_at: now,
                detail: detail.to_string(),
                held: holder.clone(),
            });
        entry.clone()
    }

    /// The placements this box stopped trying after the bound, as the heartbeat names them to
    /// core (ISS-2234 criterion 5); empty once a placement succeeded (`clear_spawn_failed`).
    pub fn stopped_placements(&self) -> Vec<runner_proto::master_placement::Stopped> {
        self.placements(true)
    }

    /// The placements with a failed start that are still retried: named to core on the beat so
    /// an outage is read while it runs, not only after the bound (ISS-2259).
    pub fn failing_placements(&self) -> Vec<runner_proto::master_placement::Stopped> {
        self.placements(false)
    }

    fn placements(&self, stopped: bool) -> Vec<runner_proto::master_placement::Stopped> {
        let mut reg = self.0.lock().expect("masters poisoned");
        lift_gone_holders(&mut reg);
        let mut out: Vec<_> = reg
            .spawn_failed
            .iter()
            .filter(|(_, f)| f.stopped() == stopped)
            .map(|(project_id, f)| {
                runner_proto::master_placement::Stopped {
                    project_id: project_id.clone(),
                    slug: f.slug.clone(),
                    name: f.name.clone(),
                    attempts: f.attempts,
                    error_kind: f.kind.clone(),
                    first_at: f.first_at,
                    at: f.last_at,
                    detail: f.detail.clone(),
                }
                .clipped()
            })
            .collect();
        out.sort_by(|a, b| a.project_id.cmp(&b.project_id));
        out.truncate(runner_proto::master_placement::WIRE_MAX);
        out
    }

    pub(crate) fn clear_spawn_failed(&self, project_id: &str) {
        let mut reg = self.0.lock().expect("masters poisoned");
        reg.spawn_failed.remove(project_id);
    }
}

/// Record a failed start where `master status` reads it (`dir`), and answer the cause the try's
/// one line names: kind, attempt, detail, and at the bound the escalation (ISS-2283 c43).
pub(crate) fn failed_start(
    masters: &Arc<Masters>,
    project_id: &str,
    slug: &str,
    name: &str,
    detail: &str,
    dir: Result<std::path::PathBuf, String>,
) -> String {
    let now = master_limit::now_unix();
    let f = masters.note_spawn_failed(project_id, slug, name, detail, now);
    keep_exit(
        slug,
        name,
        dir,
        &exit_record_at(name, f.attempts, f.exit(), now),
    );
    start_failure_cause(&f)
}

fn start_failure_cause(f: &SpawnFailure) -> String {
    let cause = format!(
        "start failed ({}, attempt {} of {SPAWN_ATTEMPTS_MAX}): {}",
        f.kind, f.attempts, f.detail
    );
    if !f.stopped() {
        return cause;
    }
    format!(
        "{cause}; ESCALATION: {} could not be started on {} attempts in a row, the first at unix {}, and no further start is tried until {}",
        f.name,
        f.attempts,
        f.first_at,
        f.lifted_by()
    )
}

fn exit_record_at(
    name: &str,
    attempts: u32,
    exit: runner_core::pane_exit::Exit,
    now: i64,
) -> runner_core::pane_exit::Record {
    runner_core::pane_exit::Record {
        pane: name.to_string(),
        read_gone_at: now,
        lived_secs: None,
        in_a_row: attempts,
        exit,
    }
}

/// Why a sweep started nothing while the wait or the bound stands.
pub(crate) fn withheld_detail(gate: &Gate) -> Option<String> {
    let f = match gate {
        Gate::Go => return None,
        Gate::Wait(f) | Gate::Stopped(f) => f,
    };
    Some(format!(
        "{} failed start(s) in a row, {} ({}): {}",
        f.attempts,
        if f.stopped() {
            format!(
                "the bound is reached and no start is tried until {}",
                f.lifted_by()
            )
        } else {
            format!(
                "the next attempt is not before unix {}",
                f.next_at().unwrap_or(0)
            )
        },
        f.kind,
        f.detail
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const E2BIG: &str = "`claude --bg` could not be run: Argument list too long (os error 7) (io error kind: ArgumentListTooLong)";

    #[test]
    fn an_always_failing_spawn_is_named_backed_off_and_stops_at_the_bound() {
        let m = Masters::new();
        let mut now = 1_000_000;
        let mut tried = 0;
        for _ in 0..200 {
            match m.spawn_gate("p", now) {
                Gate::Go => {
                    tried += 1;
                    let f = m.note_spawn_failed("p", "s", "n", E2BIG, now);
                    assert_eq!(f.kind, "ArgumentListTooLong");
                    assert_eq!(f.attempts, tried);
                }
                Gate::Wait(f) => assert!(f.next_at().unwrap() > now),
                Gate::Stopped(f) => {
                    assert_eq!(f.attempts, SPAWN_ATTEMPTS_MAX);
                    assert!(f.next_at().is_none());
                    break;
                }
            }
            now += 180; // core re-places about every 3 minutes
        }
        assert_eq!(tried, SPAWN_ATTEMPTS_MAX, "retries were not bounded");
        // 43 re-placements in 2h9m (the incident) is now 6 spawns
        assert!(matches!(
            m.spawn_gate("p", now + 86_400 * 30),
            Gate::Stopped(_)
        ));
        m.clear_spawn_failed("p");
        assert_eq!(m.spawn_gate("p", now), Gate::Go);
    }

    #[test]
    fn a_stop_after_the_bound_is_what_the_heartbeat_names_until_a_placement_succeeds() {
        let m = Masters::new();
        for n in 1..SPAWN_ATTEMPTS_MAX {
            m.note_spawn_failed(
                "p",
                "sid-growth",
                "forge-master-sid-growth",
                E2BIG,
                1_000 + n as i64,
            );
            assert!(
                m.stopped_placements().is_empty(),
                "attempt {n} is still retried"
            );
            // a failing placement is named on the beat from its first failed start (ISS-2259)
            let failing = m.failing_placements();
            assert_eq!(failing.len(), 1, "attempt {n} is named while retried");
            assert_eq!((failing[0].attempts, failing[0].first_at), (n, 1_001));
        }
        m.note_spawn_failed("p", "sid-growth", "forge-master-sid-growth", E2BIG, 2_000);
        assert_eq!(
            m.stopped_placements(),
            vec![runner_proto::master_placement::Stopped {
                project_id: "p".into(),
                slug: "sid-growth".into(),
                name: "forge-master-sid-growth".into(),
                attempts: SPAWN_ATTEMPTS_MAX,
                error_kind: "ArgumentListTooLong".into(),
                first_at: 1_001,
                at: 2_000,
                detail: E2BIG.into(),
            }]
        );
        assert!(
            m.failing_placements().is_empty(),
            "stopped is in one list only"
        );
        // the beat names it while it stands, says one empty list after the last is gone, then nothing
        let named = crate::actors::placements_report(&m, false).expect("a stopped one is named");
        assert_eq!(named.stopped.len(), 1);
        m.clear_spawn_failed("p");
        assert!(m.stopped_placements().is_empty());
        assert_eq!(
            crate::actors::placements_report(&m, true),
            Some(runner_proto::master_placement::Report::default())
        );
        assert_eq!(crate::actors::placements_report(&m, false), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn refusals_on_a_live_process_stop_counting_once_it_is_gone_and_no_other_cause_is_lifted() {
        let mut child = std::process::Command::new("sleep")
            .arg("600")
            .spawn()
            .expect("a child to hold the old master's place");
        let held = format!(
            "could not start forge-master-sid-growth: whether forge-master-sid-growth already runs could not be read, so none is started beside it: the session list leaves forge-master-sid-growth out while its process {} still runs",
            child.id()
        );
        let m = Masters::new();
        let mut now = 1_000_000;
        for _ in 0..SPAWN_ATTEMPTS_MAX {
            m.note_spawn_failed("p", "sid-growth", "forge-master-sid-growth", &held, now);
            m.note_spawn_failed("q", "other", "forge-master-other", E2BIG, now);
            now += 3_600;
        }
        let Gate::Stopped(f) = m.spawn_gate("p", now) else {
            panic!("six refusals on a live process did not reach the bound");
        };
        let said = start_failure_cause(&f);
        assert!(
            said.contains(&format!("until process {} is gone or", child.id())),
            "{said}"
        );
        let Gate::Stopped(other) = m.spawn_gate("q", now) else {
            panic!("six failed spawns did not reach the bound");
        };
        assert!(
            start_failure_cause(&other).ends_with("until this runner daemon is restarted"),
            "another cause is lifted by a restart alone"
        );
        assert_eq!(m.stopped_placements().len(), 2);

        child.kill().expect("the old master's process is killed");
        child.wait().expect("and reaped");

        assert_eq!(
            m.spawn_gate("p", now),
            Gate::Go,
            "a gone process still holds the bound"
        );
        let stopped = m.stopped_placements();
        assert_eq!(
            stopped
                .iter()
                .map(|s| s.project_id.as_str())
                .collect::<Vec<_>>(),
            ["q"],
            "only the other cause is still named stopped"
        );
        assert!(matches!(
            m.spawn_gate("q", now + 86_400 * 30),
            Gate::Stopped(_)
        ));
    }

    #[test]
    fn the_waits_double_and_cap() {
        assert_eq!(
            (1..=7).map(wait_after).collect::<Vec<_>>(),
            [60, 120, 240, 480, 960, 1800, 1800]
        );
        assert_eq!(kind_of(E2BIG), "ArgumentListTooLong");
        assert_eq!(kind_of("exited 1: nope"), "StartRefused");
    }

    #[test]
    fn a_failed_start_is_kept_where_master_status_reads_it() {
        let dir = std::env::temp_dir().join(format!("forge-spawnfail-{}", uuid::Uuid::new_v4()));
        let m = Masters::new();
        let f = m.note_spawn_failed("p", "s", "n", E2BIG, 1_000_000);
        keep_exit(
            "sid-growth",
            "forge-master-sid-growth",
            Ok(dir.clone()),
            &exit_record_at("forge-master-sid-growth", f.attempts, f.exit(), 1_000_000),
        );
        let found = runner_core::pane_exit::read(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        let line = runner_core::pane_exit::status_line(
            &found,
            1_000_060,
            &runner_platform::subagent_host::ProcHosts::system(),
        );
        assert!(
            line.contains("NOT STARTED")
                && line.contains("ArgumentListTooLong")
                && line.contains("1 attempt(s)")
                && line.contains("forge-master-sid-growth"),
            "{line}"
        );
    }
}
