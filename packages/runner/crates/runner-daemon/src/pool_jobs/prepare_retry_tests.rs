use super::super::*;
use super::*;
use crate::test_core::{fake_core_silent_on, Seen};
use std::time::Duration;

const PREPARE_PATH: &str = "/api/devices/me/pool/prepare";
const FAIL_PATH: &str = "/api/jobs/job-silent/fail";

/// One queued job in the pool, a prepare core takes and never answers, and a `/fail` it takes.
fn silent_prepare(path: &str) -> (u16, &'static str) {
    if path.starts_with("/api/devices/me/pool?") {
        return (200, r#"{"items":[{"jobId":"job-silent","type":"custom"}]}"#);
    }
    (200, r#"{"jobId":"job-silent","status":"failed"}"#)
}

/// The same, with core refusing the `/fail` by name.
fn fail_refused(path: &str) -> (u16, &'static str) {
    if path.starts_with("/api/devices/me/pool?") {
        return (200, r#"{"items":[{"jobId":"job-silent","type":"custom"}]}"#);
    }
    (
        422,
        r#"{"code":"JOB_NOT_QUEUED","detail":"job job-silent is dispatched","error":{"code":"JOB_NOT_QUEUED"}}"#,
    )
}

async fn pass(client: &runner_transport::CoreClient, registry: &JobPanes) -> Took {
    take_one(
        &JobPorts {
            pool: &CorePool {
                client,
                limit: 20,
                deadline: Duration::from_millis(200),
            },
            panes: &TmuxPanes,
            report: &CoreReport { client },
            records: &NoRecords,
        },
        registry,
        ServedProject {
            id: "project-1",
            slug: "p1",
            connectors: None,
        },
        Some("master-1"),
        4,
        None,
    )
    .await
}

fn asked(seen: &Seen, path: &str) -> Vec<String> {
    seen.lock()
        .unwrap()
        .iter()
        .filter(|(p, _)| p == path)
        .map(|(_, body)| body.clone())
        .collect()
}

#[tokio::test]
async fn a_prepare_that_never_answers_is_asked_a_bounded_number_of_times_then_failed_by_name() {
    let (client, seen) = fake_core_silent_on(Some(PREPARE_PATH), silent_prepare).await;
    let registry = JobPanes::new();

    let first = pass(&client, &registry).await;
    assert!(matches!(first, Took::PrepareFailed(_)), "{first:?}");
    // inside the wait core is not asked again, however many passes run
    for _ in 0..3 {
        let waiting = pass(&client, &registry).await;
        assert_eq!(waiting, Took::PrepareWaiting("job-silent".into()));
    }
    assert_eq!(asked(&seen, PREPARE_PATH).len(), 1);

    for n in 2..PREPARE_ATTEMPTS {
        registry.prepares.elapse("job-silent");
        let again = pass(&client, &registry).await;
        assert!(matches!(again, Took::PrepareFailed(_)), "{again:?}");
        assert_eq!(registry.prepares.count("job-silent"), n);
    }
    assert!(asked(&seen, FAIL_PATH).is_empty());

    registry.prepares.elapse("job-silent");
    let gave_up = pass(&client, &registry).await;
    assert_eq!(gave_up, Took::PrepareGaveUp("job-silent".into()));
    assert_eq!(asked(&seen, PREPARE_PATH).len() as u32, PREPARE_ATTEMPTS);

    let failed = asked(&seen, FAIL_PATH);
    assert_eq!(failed.len(), 1, "{failed:?}");
    let body: serde_json::Value = serde_json::from_str(&failed[0]).unwrap();
    assert_eq!(body["prepare"]["sessionId"], "master-1");
    let error = body["error"].as_str().unwrap();
    assert!(
        error.contains(&format!("{PREPARE_ATTEMPTS} prepares failed")),
        "{error}"
    );
    assert!(error.contains("timed out"), "{error}");
    // core took the failure, so nothing is held against the job any more
    assert_eq!(registry.prepares.count("job-silent"), 0);
}

#[tokio::test]
async fn a_failure_core_refuses_is_not_prepared_again_and_is_told_again_after_its_wait() {
    let (client, seen) = fake_core_silent_on(Some(PREPARE_PATH), fail_refused).await;
    let registry = JobPanes::new();
    for _ in 0..PREPARE_ATTEMPTS {
        registry.prepares.elapse("job-silent");
        pass(&client, &registry).await;
    }
    assert_eq!(asked(&seen, FAIL_PATH).len(), 1);
    assert_eq!(
        pass(&client, &registry).await,
        Took::PrepareWaiting("job-silent".into())
    );

    registry.prepares.elapse("job-silent");
    assert_eq!(
        pass(&client, &registry).await,
        Took::PrepareGaveUp("job-silent".into())
    );
    assert_eq!(asked(&seen, PREPARE_PATH).len() as u32, PREPARE_ATTEMPTS);
    assert_eq!(asked(&seen, FAIL_PATH).len(), 2);
}

#[test]
fn a_refusal_core_holds_the_job_back_with_is_not_counted() {
    let failures = PrepareFailures::default();
    assert_eq!(counted(&Took::Refused("issue_busy".into())), None);
    assert_eq!(counted(&Took::Refused("run_paused".into())), None);
    assert!(counted(&Took::Refused(PREPARE_OVER_BOUND.into())).is_some());
    assert!(counted(&Took::PrepareFailed("timed out after 15s".into())).is_some());
    assert_eq!(failures.next("job-1", 0), Next::Prepare);
}

#[test]
fn each_failed_prepare_waits_twice_as_long_as_the_one_before() {
    let failures = PrepareFailures::default();
    assert_eq!(failures.failed("job-1", "timed out", 0), (1, None));
    assert_eq!(failures.next("job-1", PREPARE_BACKOFF_MS - 1), Next::Wait);
    assert_eq!(failures.next("job-1", PREPARE_BACKOFF_MS), Next::Prepare);
    assert_eq!(failures.failed("job-1", "timed out", 0), (2, None));
    assert_eq!(
        failures.next("job-1", 2 * PREPARE_BACKOFF_MS - 1),
        Next::Wait
    );
    let (n, spent) = failures.failed("job-1", "timed out", 0);
    assert_eq!(n, PREPARE_ATTEMPTS);
    assert!(spent.is_some());
    // a job not listed while core holds it keeps its count; one long quiet is forgotten
    failures.forget_stale(PREPARE_FORGET_AFTER_MS - 1);
    assert_eq!(failures.count("job-1"), PREPARE_ATTEMPTS);
    failures.forget_stale(PREPARE_FORGET_AFTER_MS);
    assert_eq!(failures.count("job-1"), 0);
}
