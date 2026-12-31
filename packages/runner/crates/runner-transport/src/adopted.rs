//! An adopted session's health and what it stopped on, as the box tells core (ISS-2384).

use serde::Serialize;

use super::master::PaneFacts;
use super::{status, CoreClient, CALL_DEADLINE};
use runner_platform::error::Result;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Dialog {
    pub text: String,
    pub source: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Stop {
    pub kind: String,
    pub text: String,
    pub options: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Episode {
    #[serde(flatten)]
    pub stop: Stop,
    pub first_seen_at: i64,
    pub cleared_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Act {
    pub act: String,
    pub at: i64,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdoptedReport {
    pub name: String,
    pub folder: String,
    pub role: String,
    pub socket: String,
    pub target: String,
    pub attach_command: String,
    pub state: &'static str,
    pub dialog: Option<Dialog>,
    pub pane: Option<PaneFacts>,
    pub last_activity_ago_ms: Option<u64>,
    pub level: &'static str,
    pub holder: Option<String>,
    pub alert_after_ms: Option<i64>,
    pub stop: Option<Stop>,
    pub episodes: Vec<Episode>,
    pub acts: Vec<Act>,
}

pub fn report_body(sessions: &[AdoptedReport]) -> serde_json::Value {
    serde_json::json!({ "sessions": sessions })
}

pub async fn report(client: &CoreClient, sessions: &[AdoptedReport]) -> Result<()> {
    let req = client
        .post("/api/devices/me/adopted-sessions")
        .json(&report_body(sessions));
    status::send_within(req, "adopted-sessions", CALL_DEADLINE).await?;
    Ok(())
}
