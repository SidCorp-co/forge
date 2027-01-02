//! A job pane is ended on evidence that holds, and the pane of a job that is over does not stand
//! (ISS-1351). Each double is scripted per sweep and writes to one log.

use std::sync::Arc;

use super::*;

type Log = Arc<Mutex<Vec<String>>>;

/// A terminal whose readings the test scripts sweep by sweep.
struct Scripted {
    /// What `gone` answers, one per call; the last one repeats.
    gone: Mutex<Vec<bool>>,
    pid: Option<u32>,
    idle: Mutex<Option<Duration>>,
    names: Mutex<Vec<String>>,
    /// The highlighted choice of a dialog the pane draws, where it draws one.
    menu: Mutex<Option<String>>,
    log: Log,
}

impl Scripted {
    fn new(gone: Vec<bool>, pid: Option<u32>, idle: Option<Duration>, log: &Log) -> Self {
        Self {
            gone: Mutex::new(gone),
            pid,
            idle: Mutex::new(idle),
            names: Mutex::new(Vec::new()),
            menu: Mutex::new(None),
            log: log.clone(),
        }
    }
}

#[async_trait::async_trait]
impl Panes for Scripted {
    async fn open(
        &self,
        _name: &str,
        _cwd: &Path,
        _prompt: &str,
        _env: &[(String, String)],
        _launch: &Launch<'_>,
    ) -> Result<()> {
        unreachable!("a sweep opens nothing")
    }
    async fn released(&self, _name: &str) {}
    async fn gone(&self, _name: &str) -> bool {
        let mut gone = self.gone.lock().unwrap();
        if gone.len() > 1 {
            gone.remove(0)
        } else {
            gone[0]
        }
    }
    async fn kill(&self, name: &str) -> Result<()> {
        self.log.lock().unwrap().push(format!("kill {name}"));
        self.names.lock().unwrap().retain(|n| n != name);
        Ok(())
    }
    async fn pid(&self, _name: &str) -> Option<u32> {
        self.pid
    }
    async fn idle_for(&self, _name: &str) -> Option<Duration> {
        *self.idle.lock().unwrap()
    }
    async fn names(&self) -> Vec<String> {
        self.names.lock().unwrap().clone()
    }
    async fn prompt(&self, _name: &str) -> runner_workspace::composer::Composer {
        match self.menu.lock().unwrap().clone() {
            Some(highlighted) => runner_workspace::composer::Composer::Menu { highlighted },
            None => runner_workspace::composer::Composer::Unrecognised,
        }
    }
    async fn send_line(
        &self,
        _name: &str,
        _text: &str,
    ) -> std::result::Result<terminal::Prompt, terminal::NotTyped> {
        unreachable!("a sweep types nothing")
    }
}

/// Core answering every heartbeat with one standing, and logging each failure it is told.
struct Core {
    standing: Standing,
    log: Log,
}

#[async_trait::async_trait]
impl Report for Core {
    async fn ack(&self, _job_id: &str) -> Result<()> {
        Ok(())
    }
    async fn progress(&self, _job_id: &str, _runtime_state: Option<&str>) -> Result<Standing> {
        Ok(self.standing)
    }
    async fn fail(&self, job_id: &str, error: &str) -> Result<bool> {
        self.log
            .lock()
            .unwrap()
            .push(format!("fail {job_id}: {error}"));
        Ok(true)
    }
    async fn fail_unprepared(&self, _job_id: &str, _session_id: &str, _error: &str) -> Result<()> {
        unreachable!("no prepare fails here")
    }
    async fn kill_ack(&self, job_id: &str, outcome: &str) -> Result<()> {
        self.log
            .lock()
            .unwrap()
            .push(format!("kill-ack {job_id} {outcome}"));
        Ok(())
    }
}

const JOB: &str = "job-e";

fn holding() -> JobPanes {
    let registry = JobPanes::new();
    registry.hold(JOB, &pane_name(JOB), Watch::Unhooked, None, None, None);
    registry
}

async fn sweep(panes: &Scripted, core: &Core, registry: &JobPanes) {
    supervise(panes, core, &NoRecords, registry, &Activities::new()).await;
}

fn failures(log: &Log) -> Vec<String> {
    log.lock()
        .unwrap()
        .iter()
        .filter(|l| l.starts_with("fail "))
        .cloned()
        .collect()
}

fn core(standing: Standing, log: &Log) -> Core {
    Core {
        standing,
        log: log.clone(),
    }
}

#[tokio::test]
async fn a_pane_read_gone_once_that_answers_again_is_not_failed_and_keeps_its_slot() {
    let log: Log = Arc::default();
    let panes = Scripted::new(vec![true, false], None, None, &log);
    let core = core(Standing::Ours, &log);
    let registry = holding();
    sweep(&panes, &core, &registry).await;
    sweep(&panes, &core, &registry).await;
    sweep(&panes, &core, &registry).await;
    assert_eq!(
        failures(&log),
        Vec::<String>::new(),
        "one gone-read failed a running job, and core hands its next attempt out"
    );
    assert_eq!(
        registry.count(),
        1,
        "the slot of a live pane was given back"
    );
}

/// Unix only: the pane's process is read alive by signalling its pid, and off unix
/// `runner_platform::proc::pid_alive` answers false for every pid (debt b65f093e), so there this
/// test's own pid reads as a process that ended. What that leaves unproven on windows: a job whose
/// pane reads gone while its agent still runs is failed there, and its next attempt handed out.
#[cfg(unix)]
#[tokio::test]
async fn a_pane_read_gone_on_two_sweeps_whose_process_still_runs_is_not_failed() {
    let log: Log = Arc::default();
    // This test's own process stands in for the pane's agent: it runs for the whole test.
    let panes = Scripted::new(
        vec![false, true, true, true],
        Some(std::process::id()),
        None,
        &log,
    );
    let core = core(Standing::Ours, &log);
    let registry = holding();
    for _ in 0..4 {
        sweep(&panes, &core, &registry).await;
    }
    assert_eq!(failures(&log), Vec::<String>::new());
    assert_eq!(registry.count(), 1);
    assert_eq!(
        registry.process_of(JOB).map(|p| p.pid),
        Some(std::process::id())
    );
}

#[tokio::test]
async fn a_pane_read_gone_on_two_sweeps_with_no_process_left_is_failed_once() {
    let log: Log = Arc::default();
    let panes = Scripted::new(vec![true], None, None, &log);
    let core = core(Standing::Ours, &log);
    let registry = holding();
    sweep(&panes, &core, &registry).await;
    assert_eq!(failures(&log), Vec::<String>::new(), "failed on one read");
    sweep(&panes, &core, &registry).await;
    let failed = failures(&log);
    assert_eq!(failed.len(), 1, "{failed:?}");
    assert!(failed[0].contains("ended without reporting an outcome"));
    assert_eq!(registry.count(), 0);
}

#[tokio::test]
async fn a_job_that_is_over_leaves_no_pane_once_its_pane_is_idle() {
    let log: Log = Arc::default();
    let panes = Scripted::new(vec![false], None, Some(Duration::from_secs(10)), &log);
    let core = core(Standing::Over, &log);
    let registry = holding();
    sweep(&panes, &core, &registry).await;
    assert!(
        log.lock().unwrap().is_empty(),
        "a pane still writing was closed mid-turn: {:?}",
        log.lock().unwrap()
    );
    assert_eq!(registry.count(), 1);
    *panes.idle.lock().unwrap() = Some(IDLE_BEFORE_CLOSE);
    sweep(&panes, &core, &registry).await;
    assert_eq!(
        *log.lock().unwrap(),
        vec![format!("kill {}", pane_name(JOB))]
    );
    assert_eq!(registry.count(), 0);
}

#[tokio::test]
async fn a_job_pane_no_slot_holds_is_taken_back_and_closed_once_its_job_is_over() {
    let log: Log = Arc::default();
    let stray = pane_name("job-stray");
    let panes = Scripted::new(vec![false], None, Some(Duration::from_secs(3600)), &log);
    panes.names.lock().unwrap().push(stray.clone());
    let core = core(Standing::Over, &log);
    let registry = JobPanes::new();
    sweep(&panes, &core, &registry).await;
    assert_eq!(
        registry.count(),
        0,
        "a pane seen once with no slot may be one being opened"
    );
    sweep(&panes, &core, &registry).await;
    assert_eq!(
        *log.lock().unwrap(),
        vec![format!("kill {stray}")],
        "the pane of an ended job stood with no slot holding it, and nothing will ever close it"
    );
    assert_eq!(registry.count(), 0);
    assert!(panes.names().await.is_empty());
}

#[tokio::test]
async fn a_stray_pane_whose_job_still_runs_is_held_again_not_closed() {
    let log: Log = Arc::default();
    let stray = pane_name("job-mine");
    let panes = Scripted::new(vec![false], None, Some(Duration::from_secs(3600)), &log);
    panes.names.lock().unwrap().push(stray.clone());
    let core = core(Standing::Ours, &log);
    let registry = JobPanes::new();
    sweep(&panes, &core, &registry).await;
    sweep(&panes, &core, &registry).await;
    assert!(log.lock().unwrap().is_empty(), "{:?}", log.lock().unwrap());
    assert_eq!(registry.count(), 1);
}

/// A pool holding one retry of `earlier`, which records whether anything was prepared.
struct OneRetry {
    earlier: &'static str,
    prepared: Mutex<bool>,
}

#[async_trait::async_trait]
impl Pool for OneRetry {
    async fn claimable(
        &self,
        _project_id: &str,
    ) -> std::result::Result<Vec<PoolEntry>, ReadFailure> {
        Ok(vec![PoolEntry {
            job_id: "job-attempt-2".into(),
            job_type: "release_batch".into(),
            issue_id: None,
            issue_key: None,
            age_minutes: 0.0,
            attempts: 2,
            held_by: None,
            retry_of: Some(self.earlier.into()),
        }])
    }
    async fn prepare(&self, _job_id: &str, _session_id: &str) -> Result<Prepared> {
        *self.prepared.lock().unwrap() = true;
        Ok(Prepared::Refused(pool::Refusal::AlreadyHeld))
    }
    async fn start(&self, _job_id: &str, _session_id: &str) -> Result<Started> {
        unreachable!()
    }
    async fn release(&self, _job_id: &str, _session_id: &str) -> Result<()> {
        unreachable!()
    }
    async fn mcp_servers(&self, _project_id: &str) -> Result<ProjectMcpServers> {
        unreachable!()
    }
    async fn box_pat_reach(&self, _project_id: &str) -> BoxPatReach {
        unreachable!()
    }
}

async fn take_retry(earlier_pane_gone: bool) -> (Took, bool) {
    let log: Log = Arc::default();
    let panes = Scripted::new(vec![earlier_pane_gone], None, None, &log);
    let pool = OneRetry {
        earlier: "job-attempt-1",
        prepared: Mutex::new(false),
    };
    let core = core(Standing::Ours, &log);
    let took = take_one(
        &JobPorts {
            pool: &pool,
            panes: &panes,
            report: &core,
            records: &NoRecords,
        },
        &JobPanes::new(),
        ServedProject {
            id: "project-1",
            slug: "p1",
            connectors: None,
        },
        Some("master-session"),
        4,
        None,
    )
    .await;
    let prepared = *pool.prepared.lock().unwrap();
    (took, prepared)
}

#[tokio::test]
async fn a_retry_is_not_taken_while_the_pane_of_the_attempt_it_retries_still_stands() {
    let (took, prepared) = take_retry(false).await;
    assert_eq!(took, Took::EarlierAttemptRuns("job-attempt-2".into()));
    assert!(
        !prepared,
        "a second session was prepared on a run the first attempt's pane still acts on"
    );
}

#[tokio::test]
async fn a_retry_is_taken_once_the_pane_of_the_attempt_it_retries_has_ended() {
    let (_, prepared) = take_retry(true).await;
    assert!(prepared);
}

#[tokio::test]
async fn a_job_this_box_concludes_has_its_pane_closed_before_core_is_told_it_failed() {
    let log: Log = Arc::default();
    let panes = Scripted::new(vec![false], None, None, &log);
    let core = core(Standing::Ours, &log);
    let registry = holding();
    let live = registry.live().remove(0);
    assert!(conclude(&panes, &core, &NoRecords, &registry, &live, "over".into()).await);
    assert_eq!(
        *log.lock().unwrap(),
        vec![format!("kill {}", pane_name(JOB)), format!("fail {JOB}: over")],
        "core retries a failed job at once, so a pane still open when it hears is two sessions on one run"
    );
}

/// ISS-1470: a pane that ends seconds after its ack left only "ended without reporting an
/// outcome"; the cause readable on the row is how long it lived and the end of its transcript.
#[tokio::test]
async fn a_pane_that_ends_seconds_after_its_ack_tells_core_what_is_left_to_read() {
    let dir = std::env::temp_dir().join(format!("iss1470-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let transcript = dir.join("t.jsonl");
    std::fs::write(
        &transcript,
        "{\"type\":\"user\"}\n{\"error\":\"API Error: 529 overloaded\"}\n",
    )
    .unwrap();
    let log: Log = Arc::default();
    let panes = Scripted::new(vec![true], None, None, &log);
    let core = core(Standing::Ours, &log);
    let registry = JobPanes::new();
    registry.hold(
        JOB,
        &pane_name(JOB),
        Watch::Unhooked,
        None,
        Some(transcript.to_string_lossy().into_owned()),
        Some(now_ms() - 9_000),
    );
    sweep(&panes, &core, &registry).await;
    sweep(&panes, &core, &registry).await;
    let failed = failures(&log);
    assert_eq!(failed.len(), 1, "{failed:?}");
    assert!(failed[0].contains("ended without reporting an outcome"));
    assert!(failed[0].contains("lived 9 s"), "{}", failed[0]);
    assert!(
        failed[0].contains("API Error: 529 overloaded"),
        "{}",
        failed[0]
    );
    assert!(failed[0].contains("no process was read"), "{}", failed[0]);
    std::fs::remove_file(&transcript).unwrap();
    std::fs::remove_dir(&dir).unwrap();
}

/// FB-1753: a job pane held on Claude Code's account-switch dialog after its work, or drawing nothing
/// past its output lease, is ended here, its slot freed and the cause told core; one at a dialog a
/// moment ago, or at none, keeps its slot.
#[tokio::test]
async fn a_pane_held_on_a_dialog_or_silent_past_its_lease_is_ended_and_its_slot_freed() {
    let log: Log = Arc::default();
    let panes = Scripted::new(vec![false], None, Some(Duration::from_secs(60)), &log);
    *panes.menu.lock().unwrap() = Some("1. Switch to the new account".into());
    let ours = core(Standing::Ours, &log);
    let registry = holding();
    sweep(&panes, &ours, &registry).await;
    assert_eq!(
        failures(&log),
        Vec::<String>::new(),
        "a dialog raised a minute ago was ended"
    );
    assert_eq!(registry.count(), 1);

    *panes.idle.lock().unwrap() = Some(job_exit::ASKED_BEFORE_STOPPED);
    sweep(&panes, &ours, &registry).await;
    let failed = failures(&log);
    assert_eq!(failed.len(), 1, "{failed:?}");
    assert!(
        failed[0].contains(job_exit::STOPPED_ON_A_QUESTION),
        "{}",
        failed[0]
    );
    assert!(
        failed[0].contains("Switch to the new account"),
        "{}",
        failed[0]
    );
    assert!(log
        .lock()
        .unwrap()
        .contains(&format!("kill {}", pane_name(JOB))));
    assert_eq!(registry.count(), 0, "the slot stayed held");

    let log: Log = Arc::default();
    let panes = Scripted::new(
        vec![false],
        None,
        Some(OUTPUT_LEASE - Duration::from_secs(1)),
        &log,
    );
    let ours = core(Standing::Ours, &log);
    let registry = holding();
    sweep(&panes, &ours, &registry).await;
    assert_eq!(
        registry.count(),
        1,
        "a pane inside its output lease was ended"
    );
    *panes.idle.lock().unwrap() = Some(OUTPUT_LEASE);
    sweep(&panes, &ours, &registry).await;
    let failed = failures(&log);
    assert_eq!(failed.len(), 1, "{failed:?}");
    assert!(
        failed[0].contains("has drawn nothing on its terminal for 120m"),
        "{}",
        failed[0]
    );
    assert_eq!(registry.count(), 0);
}
