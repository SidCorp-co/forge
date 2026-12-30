/*
 * Asking core a question, and reading its answer back.
 *
 * Both halves are declarations rather than calls: `ask` returns as soon as core
 * has the row, and `answer` is a read the box repeats. Nothing here waits for a
 * human, because a session that waits is a session holding a slot.
 */

use serde::Deserialize;

use crate::{status, CoreClient};
use runner_platform::error::{Error, Result};

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub question_id: String,
    #[serde(default)]
    pub answer_shape: Option<String>,
    #[serde(default)]
    pub option_id: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    pub answered_at: Option<String>,
    pub answered_by: Option<String>,
    pub round: Option<i64>,
    /// What the person said with it; a relayed permission prompt's deny reaches the session as its
    /// reason (ISS-1268 B3).
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Deserialize)]
struct AnswerReply {
    answer: Option<Answer>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AskReply {
    question_id: String,
}

/// What the box knows when it asks. `id` is minted HERE.
#[derive(Debug, Clone)]
pub struct Ask<'a> {
    pub id: &'a str,
    pub project_id: &'a str,
    pub run_id: &'a str,
    pub issue_id: Option<&'a str>,
    pub agent_session_id: Option<&'a str>,
    pub prompt: &'a str,
    pub blocker_kind: &'a str,
    /// `None` means a choice round, which is what every box asked for before ISS-996.
    pub answer_shape: Option<&'a str>,
    pub options: serde_json::Value,
    pub recommended_option_id: &'a str,
    pub needed: Option<&'a str>,
    /// A free-text round's recommended answer; core refuses one asked of a person without it.
    pub recommended: Option<&'a str>,
    pub assumed: Option<serde_json::Value>,
    pub cost: Option<serde_json::Value>,
    pub sensitive: Option<bool>,
    /// What the question is about, in core's one shape: `{"requirement": "REQ-n"}` or
    /// `{"contract": "<project>/<contract>"}`. With no `issue_id` it is what the question stands
    /// on, listed on that requirement and answered from Needs you (FB-149).
    pub about: Option<serde_json::Value>,
    /// The Claude Code permission prompt this relays for a person to allow or deny (ISS-1268 B3):
    /// `{"session", "tool", "promptId"}`. Asked on no issue.
    pub permission_prompt: Option<serde_json::Value>,
    /// The asker's own plain text a person decides from.
    pub plain: Option<&'a str>,
    /// The project rule naming the person's act asked for (ISS-869): it admits the ask on any profile.
    pub rule: Option<&'a str>,
    /// The asker judged the decision serious (REQ-79 BC-13).
    pub serious: bool,
}

pub async fn ask(client: &CoreClient, req: Ask<'_>) -> Result<String> {
    let body = ask_body(req);
    let resp = status::sent(
        client.post("/api/devices/me/questions").json(&body),
        "question ask",
    )
    .await?;
    let resp = status::checked(resp, "question ask").await?;
    let parsed: AskReply = status::decode(resp, "question ask").await?;
    Ok(parsed.question_id)
}

/// The device door's ask body: every field the box knows, and none it does not.
fn ask_body(req: Ask<'_>) -> serde_json::Value {
    let mut body = serde_json::json!({
        "id": req.id,
        "projectId": req.project_id,
        "runId": req.run_id,
        "prompt": req.prompt,
        "blockerKind": req.blocker_kind,
        "options": req.options,
        "recommendedOptionId": req.recommended_option_id,
    });
    if let Some(v) = req.answer_shape {
        body["answerShape"] = serde_json::json!(v);
    }
    if let Some(v) = req.needed {
        body["needed"] = serde_json::json!(v);
    }
    if let Some(v) = req.recommended {
        body["recommended"] = serde_json::json!(v);
    }
    if let Some(v) = req.issue_id {
        body["issueId"] = serde_json::json!(v);
    }
    if let Some(v) = req.agent_session_id {
        body["agentSessionId"] = serde_json::json!(v);
    }
    if let Some(v) = req.assumed {
        body["assumed"] = v;
    }
    if let Some(v) = req.cost {
        body["cost"] = v;
    }
    if req.sensitive == Some(true) {
        body["sensitive"] = serde_json::json!(true);
    }
    if let Some(v) = req.about {
        body["about"] = v;
    }
    if let Some(v) = req.permission_prompt {
        body["permissionPrompt"] = v;
    }
    if let Some(v) = req.plain {
        body["plain"] = serde_json::json!(v);
    }
    if let Some(v) = req.rule {
        body["rule"] = serde_json::json!(v);
    }
    if req.serious {
        body["serious"] = serde_json::json!(true);
    }
    body
}

/// End the relayed permission prompt `question_id` this box asked for `run_id`: nobody answered
/// within `waited_seconds`, and the box denied the call (ISS-1268 B3). Core tells the project's
/// admins.
pub async fn expire(
    client: &CoreClient,
    question_id: &str,
    run_id: &str,
    project_id: &str,
    waited_seconds: u64,
) -> Result<()> {
    let path = format!("/api/devices/me/questions/{question_id}/expire");
    let body = serde_json::json!({
        "runId": run_id,
        "projectId": project_id,
        "waitedSeconds": waited_seconds,
    });
    let resp = status::sent(client.post(&path).json(&body), "question expire").await?;
    status::checked(resp, "question expire").await?;
    Ok(())
}

/// `run_id` goes through the client's own query serializer rather than into the
/// string. A run identity is free text on core's side, so one carrying `+`, `&`,
/// `#` or a space interpolated straight in reaches the server as a different
/// value — `+` as a space, `&` as the end of the parameter — and the waiter
/// lookup misses. That is a read-back that fails for a question this box really
/// did ask, which is the silence this whole path exists to end (ISS-1210).
pub async fn answer(
    client: &CoreClient,
    question_id: &str,
    run_id: &str,
) -> Result<Option<Answer>> {
    let path = format!("/api/devices/me/questions/{question_id}");
    let req = client.get(&path).query(&[("runId", run_id)]);
    let resp = status::sent(req, "question read").await?;
    if resp.status().as_u16() == 404 {
        return Err(Error::Other(format!(
            "question read: {question_id} is not registered to this box for run {run_id}"
        )));
    }
    let resp = status::checked(resp, "question read").await?;
    let parsed: AnswerReply = status::decode(resp, "question read").await?;
    Ok(parsed.answer)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask_of(issue_id: Option<&'static str>, about: Option<serde_json::Value>) -> Ask<'static> {
        Ask {
            id: "q1",
            project_id: "p1",
            run_id: "r1",
            issue_id,
            agent_session_id: None,
            prompt: "May a referral manager download the report?",
            blocker_kind: "human",
            answer_shape: None,
            options: serde_json::json!([]),
            recommended_option_id: "no",
            needed: None,
            recommended: None,
            assumed: None,
            cost: None,
            sensitive: None,
            about,
            permission_prompt: None,
            plain: None,
            rule: None,
            serious: false,
        }
    }

    #[test]
    fn a_requirement_only_ask_sends_its_about_and_no_issue() {
        let body = ask_body(ask_of(
            None,
            Some(serde_json::json!({"requirement": "REQ-74"})),
        ));
        assert_eq!(body["about"], serde_json::json!({"requirement": "REQ-74"}));
        assert!(body.get("issueId").is_none());
        assert_eq!(body["projectId"], "p1");
    }

    #[test]
    fn an_ask_naming_a_rule_and_marked_serious_sends_both_and_one_without_sends_neither() {
        let plain = ask_body(ask_of(Some("i1"), None));
        assert!(plain.get("rule").is_none() && plain.get("serious").is_none());
        let mut ruled = ask_of(Some("i1"), None);
        ruled.rule = Some("release-decider-ok-is-go");
        ruled.serious = true;
        let body = ask_body(ruled);
        assert_eq!(body["rule"], "release-decider-ok-is-go");
        assert_eq!(body["serious"], true);
    }

    #[test]
    fn an_ask_with_no_about_sends_none() {
        let body = ask_body(ask_of(Some("i1"), None));
        assert!(body.get("about").is_none());
        assert_eq!(body["issueId"], "i1");
    }
}
