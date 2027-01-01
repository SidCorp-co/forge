//! An agent session that is not Claude Code, as the box that registered it tells core (ISS-2414).

use serde::Serialize;

use super::{status, CoreClient, CALL_DEADLINE};
use runner_platform::error::Result;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LastTurn {
    pub at: i64,
    pub by: Option<String>,
    pub summary: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentReport {
    pub name: String,
    pub project: String,
    pub manager: String,
    pub program: String,
    pub session_id_file: String,
    pub session_id: Option<String>,
    pub transcript: Option<String>,
    pub caller_log: Option<String>,
    pub state: &'static str,
    pub reason: Option<String>,
    pub last_turn: Option<LastTurn>,
}

pub fn report_body(agents: &[AgentReport]) -> serde_json::Value {
    serde_json::json!({ "agents": agents })
}

pub async fn report(client: &CoreClient, agents: &[AgentReport]) -> Result<()> {
    let req = client
        .post("/api/devices/me/registered-agents")
        .json(&report_body(agents));
    status::send_within(req, "registered-agents", CALL_DEADLINE).await?;
    Ok(())
}

pub async fn forget(client: &CoreClient, name: &str) -> Result<()> {
    let req = client.delete(&format!("/api/devices/me/registered-agents/{name}"));
    status::send_within(req, "registered-agents", CALL_DEADLINE).await?;
    Ok(())
}
