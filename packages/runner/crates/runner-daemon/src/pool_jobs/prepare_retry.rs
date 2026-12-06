//! A pool prepare that did not answer, or that core refused past its own bound, is asked again a
//! bounded number of times, each after a longer wait, and then the job is failed to core by name
//! (ISS-1651).
//!
//! Before this a box asked again on every pass with no count: forge-dev's prepare timed out at the
//! box's 15 s wait 371 times in an afternoon while the job stayed queued and nothing said why. Only
//! those two outcomes are counted. Every other refusal is core holding the job back on purpose (its
//! run is paused, its issue is busy, its policy cannot place it) and is asked again as before.

use std::collections::HashMap;
use std::sync::Mutex;

use super::{now_ms, prepare, JobPanes, JobPorts, PreparedJob, Report, Took};

/// How many prepares of one job may fail before the job is failed to core.
pub const PREPARE_ATTEMPTS: u32 = 3;

/// The wait after the first failed prepare of a job; each later failure doubles it.
pub const PREPARE_BACKOFF_MS: i64 = 30_000;

/// How long a job's failed prepares are remembered after its last one. A job core still holds is
/// not listed until that hold is given back, minutes later, and its count must survive that.
pub const PREPARE_FORGET_AFTER_MS: i64 = 60 * 60 * 1000;

/// The refusal word core answers a prepare past its bound with (`POOL_PREPARE_OVER_BOUND`).
pub const PREPARE_OVER_BOUND: &str = "prepare_over_bound";

#[derive(Debug, Clone)]
struct Failing {
    count: u32,
    failed_at: i64,
    retry_at: i64,
    last: String,
}

/// What this box does with a listed job now.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Next {
    Prepare,
    /// Its last prepare failed and its wait has not passed.
    Wait,
    /// Its prepares are spent and core has not taken its failure yet: tell core again, with why.
    Report(String),
}

/// The failed prepares of each job this box was refused or not answered for, by job id.
#[derive(Debug, Default)]
pub struct PrepareFailures {
    by_job: Mutex<HashMap<String, Failing>>,
}

fn backoff_after(count: u32) -> i64 {
    PREPARE_BACKOFF_MS.saturating_mul(1 << count.saturating_sub(1).min(16))
}

fn reason(f: &Failing) -> String {
    format!(
        "this box could not prepare the job: {} prepares failed, the last with: {}",
        f.count, f.last
    )
}

impl PrepareFailures {
    pub(crate) fn next(&self, job_id: &str, now: i64) -> Next {
        let Ok(by_job) = self.by_job.lock() else {
            return Next::Prepare;
        };
        match by_job.get(job_id) {
            None => Next::Prepare,
            Some(f) if now < f.retry_at => Next::Wait,
            Some(f) if f.count >= PREPARE_ATTEMPTS => Next::Report(reason(f)),
            Some(_) => Next::Prepare,
        }
    }

    /// One more prepare of the job failed with `why`: the reason to fail it to core once its
    /// attempts are spent, else `None` and the wait before it is asked again.
    pub(crate) fn failed(&self, job_id: &str, why: &str, now: i64) -> (u32, Option<String>) {
        let Ok(mut by_job) = self.by_job.lock() else {
            return (0, None);
        };
        let f = by_job.entry(job_id.to_string()).or_insert(Failing {
            count: 0,
            failed_at: now,
            retry_at: now,
            last: String::new(),
        });
        f.count += 1;
        f.failed_at = now;
        f.last = why.to_string();
        f.retry_at = now.saturating_add(backoff_after(f.count));
        let spent = (f.count >= PREPARE_ATTEMPTS).then(|| reason(f));
        (f.count, spent)
    }

    /// The report core did not take is sent again once the last wait has passed again.
    pub(crate) fn report_unsent(&self, job_id: &str, now: i64) {
        if let Ok(mut by_job) = self.by_job.lock() {
            if let Some(f) = by_job.get_mut(job_id) {
                f.retry_at = now.saturating_add(backoff_after(f.count));
            }
        }
    }

    pub(crate) fn forget(&self, job_id: &str) {
        if let Ok(mut by_job) = self.by_job.lock() {
            by_job.remove(job_id);
        }
    }

    /// Drop what is held for jobs whose last prepare failed longer ago than the box remembers.
    pub(crate) fn forget_stale(&self, now: i64) {
        if let Ok(mut by_job) = self.by_job.lock() {
            by_job.retain(|_, f| now.saturating_sub(f.failed_at) < PREPARE_FORGET_AFTER_MS);
        }
    }

    /// The prepares this box counts against the job so far.
    pub fn count(&self, job_id: &str) -> u32 {
        self.by_job
            .lock()
            .ok()
            .and_then(|m| m.get(job_id).map(|f| f.count))
            .unwrap_or(0)
    }

    /// The job's wait has passed, as if its time had come.
    #[cfg(test)]
    pub(crate) fn elapse(&self, job_id: &str) {
        if let Ok(mut by_job) = self.by_job.lock() {
            if let Some(f) = by_job.get_mut(job_id) {
                f.retry_at = i64::MIN;
            }
        }
    }
}

/// What a failed prepare counts as: its words where it timed out, failed in transit or was refused
/// past core's bound, else `None` for a refusal core holds the job back with on purpose.
fn counted(not_taken: &Took) -> Option<String> {
    match not_taken {
        Took::PrepareFailed(e) => Some(e.clone()),
        Took::Refused(word) if word == PREPARE_OVER_BOUND => Some(format!(
            "core refused it {PREPARE_OVER_BOUND}, its prepare not done within core's bound"
        )),
        _ => None,
    }
}

/// Prepare the job, counting a prepare that failed against it; once its attempts are spent it is
/// failed to core instead of prepared again.
pub(crate) async fn prepare_counted(
    ports: &JobPorts<'_>,
    registry: &JobPanes,
    job_id: &str,
    session_id: &str,
    project_id: &str,
) -> std::result::Result<Box<PreparedJob>, Took> {
    let failures = &registry.prepares;
    if let Next::Report(reason) = failures.next(job_id, now_ms()) {
        let report = ports.report;
        return Err(
            report_unprepared(report, failures, project_id, job_id, session_id, &reason).await,
        );
    }
    match prepare(ports.pool, job_id, session_id, project_id).await {
        Ok(prepared) => {
            failures.forget(job_id);
            Ok(prepared)
        }
        Err(not_taken) => Err(after_failed_prepare(
            ports.report,
            failures,
            project_id,
            job_id,
            session_id,
            not_taken,
        )
        .await),
    }
}

/// Count a prepare that failed; once the job's attempts are spent, fail it to core by name.
async fn after_failed_prepare(
    report: &dyn Report,
    failures: &PrepareFailures,
    project_id: &str,
    job_id: &str,
    session_id: &str,
    not_taken: Took,
) -> Took {
    let Some(why) = counted(&not_taken) else {
        return not_taken;
    };
    let now = now_ms();
    match failures.failed(job_id, &why, now) {
        (n, None) => {
            tracing::warn!(
                "[pool] {project_id}: prepare {n} of {PREPARE_ATTEMPTS} for job {job_id} failed ({why}) — asked again in {}s",
                backoff_after(n) / 1000
            );
            not_taken
        }
        (_, Some(reason)) => {
            report_unprepared(report, failures, project_id, job_id, session_id, &reason).await
        }
    }
}

/// Fail to core the job this box could not prepare, saying what core answered where it refused.
async fn report_unprepared(
    report: &dyn Report,
    failures: &PrepareFailures,
    project_id: &str,
    job_id: &str,
    session_id: &str,
    reason: &str,
) -> Took {
    match report.fail_unprepared(job_id, session_id, reason).await {
        Ok(()) => {
            failures.forget(job_id);
            tracing::error!("[pool] {project_id}: job {job_id} failed to core: {reason}");
        }
        Err(e) => {
            failures.report_unsent(job_id, now_ms());
            tracing::error!(
                "[pool] {project_id}: job {job_id} could not be failed to core ({e}) — it is not prepared again, and core is told again after its wait: {reason}"
            );
        }
    }
    Took::PrepareGaveUp(job_id.to_string())
}

#[cfg(test)]
#[path = "prepare_retry_tests.rs"]
mod tests;
