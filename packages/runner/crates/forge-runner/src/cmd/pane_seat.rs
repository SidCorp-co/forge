//! Which seat in a placed pane a call is made from: the pane's own session (`lead`) or a subagent
//! working inside it (`subagent`), ISS-2095.
//!
//! One checkout credential serves a master and every run it declared, and a subagent's shell is the
//! master's: same environment, its working directory reset to the master's checkout between calls.
//! Only the `PreToolUse` payload says who made a tool call (a subagent's carries its `agent_id`), so
//! the pane's gate prefixes each Bash command with the seat, and `forge-runner api` sends it to core
//! as `x-forge-seat` (`packages/contracts/src/run-context.ts:RUN_CONTEXT_SEAT_HEADER`). Core gives the
//! master's doors to `lead` alone while runs are open under it.

use serde_json::Value;

/// The variable the gate exports in front of a pane's Bash command.
pub(crate) const SEAT_ENV: &str = "FORGE_SEAT";
/// The header `forge-runner api` names the seat by.
pub(crate) const SEAT_HEADER: &str = "x-forge-seat";
pub(crate) const LEAD: &str = "lead";
pub(crate) const SUBAGENT: &str = "subagent";

/// The seat `$FORGE_SEAT` names, where it names one of the two.
pub(crate) fn seat_of(env: Option<&str>) -> Option<&'static str> {
    match env.map(str::trim) {
        Some(LEAD) => Some(LEAD),
        Some(SUBAGENT) => Some(SUBAGENT),
        _ => None,
    }
}

/// The Bash input of `payload` with its seat exported in front of the command; none for any other
/// tool or a payload that carries no command.
pub(crate) fn seated_input(payload: &Value) -> Option<Value> {
    if payload.get("tool_name").and_then(Value::as_str) != Some("Bash") {
        return None;
    }
    let input = payload.get("tool_input")?.as_object()?;
    let command = input.get("command")?.as_str()?;
    let from_subagent = payload
        .get("agent_id")
        .and_then(Value::as_str)
        .is_some_and(|a| !a.is_empty());
    let seat = if from_subagent { SUBAGENT } else { LEAD };
    let mut seated = input.clone();
    seated.insert(
        "command".into(),
        Value::String(format!("export {SEAT_ENV}={seat}\n{command}")),
    );
    Some(Value::Object(seated))
}

/// The gate's answer with the seated input in it, beside whatever `told` already said.
pub(crate) fn said_with(told: Option<&str>, seated: Value) -> String {
    let mut out = told
        .and_then(|t| serde_json::from_str::<Value>(t).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| serde_json::json!({}));
    let specific = out
        .as_object_mut()
        .map(|o| {
            o.entry("hookSpecificOutput")
                .or_insert_with(|| serde_json::json!({}))
        })
        .and_then(Value::as_object_mut);
    if let Some(specific) = specific {
        specific.insert("hookEventName".into(), Value::String("PreToolUse".into()));
        specific.insert("updatedInput".into(), seated);
    }
    out.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bash(agent: Option<&str>) -> Value {
        let mut p = serde_json::json!({
            "hook_event_name": "PreToolUse", "tool_name": "Bash",
            "tool_input": {"command": "cd /r && forge-runner api support/master-notes", "timeout": 5000}
        });
        if let Some(a) = agent {
            p["agent_id"] = Value::String(a.into());
        }
        p
    }

    /// The judge's case: a run's subagent calls from outside its checkout, so only its seat says
    /// it is not the master.
    #[test]
    fn a_subagent_s_command_says_subagent_and_the_pane_s_own_says_lead() {
        let sub = seated_input(&bash(Some("a1b2"))).unwrap();
        assert_eq!(
            sub["command"],
            "export FORGE_SEAT=subagent\ncd /r && forge-runner api support/master-notes"
        );
        assert_eq!(sub["timeout"], 5000, "the rest of the input is kept");
        let lead = seated_input(&bash(None)).unwrap();
        assert!(lead["command"]
            .as_str()
            .unwrap()
            .starts_with("export FORGE_SEAT=lead\n"));
        let empty_agent = seated_input(&bash(Some(""))).unwrap();
        assert!(empty_agent["command"]
            .as_str()
            .unwrap()
            .starts_with("export FORGE_SEAT=lead\n"));
    }

    #[test]
    fn no_other_tool_and_no_commandless_call_is_seated() {
        let read = serde_json::json!({"tool_name": "Read", "tool_input": {"file_path": "/x"}});
        assert_eq!(seated_input(&read), None);
        let odd = serde_json::json!({"tool_name": "Bash", "tool_input": {"command": 3}});
        assert_eq!(seated_input(&odd), None);
    }

    #[test]
    fn the_seat_rides_beside_what_the_gate_already_told() {
        let seated = serde_json::json!({"command": "export FORGE_SEAT=lead\nls"});
        let alone: Value = serde_json::from_str(&said_with(None, seated.clone())).unwrap();
        assert_eq!(alone["hookSpecificOutput"]["hookEventName"], "PreToolUse");
        assert_eq!(alone["hookSpecificOutput"]["updatedInput"], seated);
        let told = r#"{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"an answer"}}"#;
        let both: Value = serde_json::from_str(&said_with(Some(told), seated.clone())).unwrap();
        assert_eq!(both["hookSpecificOutput"]["additionalContext"], "an answer");
        assert_eq!(both["hookSpecificOutput"]["updatedInput"], seated);
    }

    #[test]
    fn only_the_two_seats_are_read_from_the_environment() {
        assert_eq!(seat_of(Some("lead")), Some(LEAD));
        assert_eq!(seat_of(Some(" subagent ")), Some(SUBAGENT));
        assert_eq!(seat_of(Some("master")), None);
        assert_eq!(seat_of(None), None);
    }
}
