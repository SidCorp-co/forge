use std::path::{Path, PathBuf};

use runner_core::job_exit;
use runner_transport::pool::{PreparedJob, Started};
use runner_workspace::checkout_key_pin;
use runner_workspace::mcp::config::CLI_BORROW_VAR;

use super::{give_back, JobPorts, Took};

pub(super) async fn unreadable_credential(
    ports: &JobPorts<'_>,
    prepared: &PreparedJob,
    pane: &str,
    session_id: &str,
    project_id: &str,
    cwd: &Path,
    env: &[(String, String)],
) -> Option<Took> {
    let handed = env
        .iter()
        .find(|(k, _)| k == CLI_BORROW_VAR)
        .map(|(_, v)| PathBuf::from(v));
    let settled = checkout_key_pin::settle(cwd, handed.as_deref());
    if let Some(said) = &settled.said {
        tracing::warn!("[pool] {project_id}: job {}: {said}", prepared.job_id);
    }
    let effective = settled.effective?;
    let why = checkout_key_pin::unreadable(&effective.path)?;
    let reason =
        job_exit::credential_unreadable_reason(pane, &effective.path, &effective.origin, &why);
    let code = job_exit::CHECKOUT_CREDENTIAL_UNREADABLE;
    Some(fail_at_once(ports, prepared, session_id, project_id, code, &reason).await)
}

/// Failed at once under a `[CREDENTIAL_REFUSED]` reason, which core ends unretried (ISS-2405).
pub(super) async fn fail_at_once(
    ports: &JobPorts<'_>,
    prepared: &PreparedJob,
    session_id: &str,
    project_id: &str,
    code: &str,
    reason: &str,
) -> Took {
    match ports.pool.start(&prepared.job_id, session_id).await {
        Ok(Started::Ok) => {}
        Ok(Started::Refused(r)) => return Took::Refused(r.as_str().to_string()),
        Err(e) => {
            give_back(ports.pool, &prepared.job_id, session_id).await;
            tracing::error!(
                "[pool] {project_id}: job {} not started ({e}) and given back; {reason}",
                prepared.job_id
            );
            return Took::GaveBack(prepared.job_id.clone());
        }
    }
    if let Err(e) = ports.report.fail(&prepared.job_id, reason).await {
        tracing::error!(
            "[pool] {project_id}: job {} could not be failed on its refusal ({e}); core reaps it: {reason}",
            prepared.job_id
        );
    } else {
        tracing::error!("[pool] {project_id}: job {}: {reason}", prepared.job_id);
    }
    Took::Refused(code.to_string())
}
