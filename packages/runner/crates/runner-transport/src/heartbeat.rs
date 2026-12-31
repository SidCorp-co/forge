//! Device heartbeat: `POST /api/devices/heartbeat` (~every 30s).
//!
//! It also carries this box's declaration-gate condition. The heartbeat is the
//! carrier because the degraded case is DEFINED by the control socket or the
//! role list having failed, and neither is on this path — so it is up exactly
//! when the thing being reported is down (ISS-1192).
//!
//! It carries this box's pool reads for the same reason: a read answered 520 at
//! the gateway never reaches core, and this route answered normally around every
//! one measured (ISS-1234).

use super::{status, CoreClient, CALL_DEADLINE};
use runner_platform::error::Result;
use serde::Deserialize;

pub const INTERVAL_SECS: u64 = 30;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeartbeatResponse {
    #[serde(default)]
    server_time: Option<String>,
    #[serde(default)]
    gate: Option<GateAck>,
    #[serde(default)]
    pool: Option<GateAck>,
    #[serde(default)]
    binaries: Option<GateAck>,
    #[serde(default)]
    disk: Option<GateAck>,
    #[serde(default)]
    master_placements: Option<GateAck>,
    #[serde(default)]
    orientations: Option<Revisions>,
    #[serde(default)]
    runner_release: Option<ServedRelease>,
}

/// The runner build core's `install/latest.json` serves now, as the heartbeat
/// names it (ISS-1358): the update loop checks again when it moves, rather than
/// only on its six-hour timer.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct ServedRelease {
    pub version: String,
    #[serde(default)]
    pub commit: Option<String>,
}

/// Each assigned project's orientation revision, by project id: the sha256 of
/// the body core serves it on `me/runners` (ISS-1066).
pub type Revisions = std::collections::BTreeMap<String, String>;

/// What core says it did with the gate condition. A refusal is carried back
/// rather than swallowed: a box reporting into nothing and not knowing it is
/// the defect this report exists to end, arriving from inside the fix.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GateAck {
    #[serde(default)]
    accepted: bool,
    #[serde(default)]
    reason: Option<String>,
}

/// What core said about the gate, separated from the request so the refusal
/// path can be asserted without a server.
fn gate_refusal(parsed: Option<GateAck>) -> Option<String> {
    parsed.and_then(|g| {
        if g.accepted {
            None
        } else {
            Some(g.reason.unwrap_or_else(|| "no reason given".to_string()))
        }
    })
}

/// What this box says about itself on every beat, read in one place so the
/// tick and a test build the same body.
#[derive(Debug, Default)]
pub struct Conditions {
    pub gate: Option<runner_proto::gate::Condition>,
    /// `None` sends no `pool` key, which core reads as "changes nothing"; a list,
    /// even an empty one, is the box's whole picture. A record that exists and
    /// cannot be read is no picture, so it is `None`, never an empty list.
    pub pool: Option<Vec<runner_proto::pool_read::Condition>>,
    /// Every binary a pane needs that this box cannot resolve now. `None` sends
    /// no `binaries` key, which core reads as "changes nothing"; a list, even an
    /// empty one, is the box's whole picture.
    pub binaries: Option<Vec<runner_proto::binaries::Missing>>,
    /// The permission dialogs this box answered for its panes, per project.
    /// Rides inside `gate`, and only when there is one to name: a core that
    /// predates it refuses the gate report by name rather than the heartbeat.
    pub dialogs: Vec<runner_proto::dialogs::Answered>,
    /// What each scratch root's filesystem had left at the last reading. `None`
    /// sends no `disk` key, which core reads as "changes nothing": a box that
    /// has not read yet says nothing rather than an empty picture.
    pub disk: Option<Vec<runner_proto::disk::Root>>,
    /// A channel agent's rooms (ISS-946, ISS-1268 BR), as `capabilities.chatRooms`: each live
    /// room's project by the session it serves, and why none can be made where that is so. `None`
    /// where this box runs no room agents as background sessions, which says nothing.
    pub chat_rooms: Option<serde_json::Value>,
    /// The device's headroom for Forge Boxes and the modes it serves (ISS-1276, `box-wire.ts`
    /// `boxHealthReportSchema`). `None` sends no `box` key: nothing was measured this beat.
    pub boxes: Option<serde_json::Value>,
    /// The masters this box stopped placing after the bound (ISS-2234). `None` sends no
    /// `masterPlacements` key, which core reads as "changes nothing"; a list, even an empty one,
    /// is the box's whole picture, and the empty one is what clears a failure core holds.
    pub master_placements: Option<runner_proto::master_placement::Report>,
    /// The exact names of the claude.ai connectors and installed plugin servers this box knows
    /// (ISS-2114), as `capabilities.connectors`, which core checks a project's connector policy
    /// against. `None` where the Claude config directory cannot be resolved, which says nothing.
    pub connectors: Option<Vec<String>>,
}

/// What core answered a beat with.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Answer {
    pub refused: Refused,
    /// `None` where core named no revisions: one older than this runner, or one
    /// that could not compose them for this beat.
    pub orientations: Option<Revisions>,
    /// `None` where core serves no runner build, or is older than ISS-1358.
    pub release: Option<ServedRelease>,
}

/// Core's reasons for refusing either condition while taking the heartbeat.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Refused {
    pub gate: Option<String>,
    pub pool: Option<String>,
    pub binaries: Option<String>,
    pub disk: Option<String>,
    pub master_placements: Option<String>,
}

pub async fn beat(client: &CoreClient, conditions: &Conditions) -> Result<Answer> {
    beat_with(client, conditions)
        .await
        .map(|(_, answer)| answer)
}

/// Like [`beat`] but returns the core's `serverTime` so callers (e.g. `doctor`)
/// can prove core reachability with a concrete value. `401` maps to a clear
/// `UNAUTHORIZED` error so callers can prompt a re-login.
pub async fn beat_verbose(client: &CoreClient) -> Result<String> {
    beat_with(client, &Conditions::default())
        .await
        .map(|(time, _)| time)
}

async fn beat_with(client: &CoreClient, conditions: &Conditions) -> Result<(String, Answer)> {
    // The RELEASED identity, not Cargo's — core compares a box against both halves,
    // and a box that answered with Cargo's number reported the same 0.17.0 as the
    // release while running seven commits of different code (ISS-1165).
    let body = heartbeat_body(
        runner_update::CURRENT_VERSION,
        runner_update::build_commit(),
        conditions,
    );
    let req = client.post("/api/devices/heartbeat").json(&body);
    let parsed: HeartbeatResponse = status::fetch_within(req, "heartbeat", CALL_DEADLINE).await?;
    Ok(answer_of(parsed))
}

/// The answer a parsed beat carries, separated so it can be asserted without a server.
fn answer_of(parsed: HeartbeatResponse) -> (String, Answer) {
    (
        parsed.server_time.unwrap_or_default(),
        Answer {
            refused: Refused {
                gate: gate_refusal(parsed.gate),
                pool: gate_refusal(parsed.pool),
                binaries: gate_refusal(parsed.binaries),
                disk: gate_refusal(parsed.disk),
                master_placements: gate_refusal(parsed.master_placements),
            },
            orientations: parsed.orientations,
            release: parsed.runner_release,
        },
    )
}

/// The gate object exactly as it rides on the heartbeat body, separated from
/// the request so the shape can be asserted without a server.
pub fn gate_body(
    gate: &runner_proto::gate::Condition,
    dialogs: &[runner_proto::dialogs::Answered],
) -> serde_json::Value {
    let mut body = serde_json::json!({ "degraded": gate });
    if !dialogs.is_empty() {
        body["dialogs"] = serde_json::json!(dialogs);
    }
    body
}

/// The whole body, built where it can be read without a server. Only the
/// degraded half of the gate travels: `undeclared` shares the box's file, is a
/// different fact with its own treatment owed, and sending it with nothing
/// reading it would be the unread counter this ends (ISS-1192).
pub(crate) fn heartbeat_body(
    version: &str,
    commit: Option<&str>,
    conditions: &Conditions,
) -> serde_json::Value {
    let mut body = serde_json::json!({
        "agentVersion": version,
        "capabilities": capabilities(runner_platform::confine::availability()),
    });
    body["capabilities"]["confineRuns"] = runner_platform::config::Config::load()
        .is_ok_and(|c| c.runner.confine_runs)
        .into();
    if let Some(commit) = commit {
        body["agentCommit"] = serde_json::Value::String(commit.to_string());
    }
    if let Some(gate) = &conditions.gate {
        body["gate"] = gate_body(gate, &conditions.dialogs);
    }
    if let Some(pool) = &conditions.pool {
        body["pool"] = pool_body(pool);
    }
    if let Some(missing) = &conditions.binaries {
        body["binaries"] = serde_json::json!({ "missing": missing });
    }
    if let Some(roots) = &conditions.disk {
        body["disk"] = serde_json::json!({ "roots": roots });
    }
    if let Some(rooms) = &conditions.chat_rooms {
        body["capabilities"]["chatRooms"] = rooms.clone();
    }
    if let Some(names) = &conditions.connectors {
        body["capabilities"]["connectors"] = serde_json::json!(names);
    }
    if let Some(boxes) = &conditions.boxes {
        body["box"] = boxes.clone();
    }
    if let Some(report) = &conditions.master_placements {
        body["masterPlacements"] =
            serde_json::json!({ "stopped": report.stopped, "failing": report.failing });
    }
    body
}

/// What this box can do for a session. A session handed a `forgeToken` on `agent:start` runs
/// under it (ISS-17), and so does a follow-up handed one on `agent:send` (ISS-27); core picks
/// only a box that says so for a turn that answers a person. `confinedChat` is whether a session
/// core marks `confined` runs holding that token alone, `confinedChatNetwork` whether it also
/// reaches only the hosts its egress proxy allows — a runner that predates it says nothing — and
/// where it cannot, why not, which core names when it refuses a chat door's turn here.
///
/// REQ-75 r5: `chatCheckoutModes` is whether a confined session can be shown its checkout
/// read-only or not at all (`checkout` on a turn frame), and `supportBuilds` whether it can work
/// in a room's working copy that this box commits and pushes (`build.push`) — both sandbox mounts,
/// so false where the box cannot confine. `ownerCheckouts` (ISS-765) is whether it runs an
/// owner-mode channel agent confined in its own clone, its git and `gh` asking core for a
/// credential to that repository alone. `hostCommands` is whether this box runs a command on a
/// named host over its own SSH (`host.command`), which needs no sandbox; `opsReads` (ISS-871) whether
/// it runs a read a room's grant declares from its fixed argv with no shell (`ops.read`), nor needs one.
/// `siblingCheckouts` (ISS-874) is whether it shows a channel agent the checkouts of the projects it
/// follows read-only beside its own, a sandbox mount like the rest. `confinedRuns` (ISS-2056) is
/// whether a dispatched run's pane can start in a sandbox; whether this box's policy says it must
/// (`[runner] confine_runs`) rides beside it as `confineRuns`, and a box where the policy is on and
/// the capability is not refuses its runs `BOX_CANNOT_CONFINE_RUN`.
pub(crate) fn capabilities(confine: &runner_platform::confine::Availability) -> serde_json::Value {
    let mut out = serde_json::json!({
        "turnCredential": true,
        "followUpCredential": true,
        "hostCommands": true,
        "opsReads": true,
        "paneSeats": true,
    });
    let confines = matches!(confine, runner_platform::confine::Availability::Available);
    out["confinedChat"] = confines.into();
    out["confinedChatNetwork"] = confines.into();
    out["chatCheckoutModes"] = confines.into();
    out["supportBuilds"] = confines.into();
    out["ownerCheckouts"] = confines.into();
    out["siblingCheckouts"] = confines.into();
    out["confinedRuns"] = confines.into();
    if let runner_platform::confine::Availability::Unavailable(why) = confine {
        out["confinedChatUnavailable"] = why.clone().into();
    }
    out
}

/// The pool object exactly as it rides on the heartbeat body.
pub fn pool_body(pool: &[runner_proto::pool_read::Condition]) -> serde_json::Value {
    serde_json::json!({ "projects": pool })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_master_stopped_after_the_bound_rides_on_the_beat_and_an_empty_list_clears_it() {
        use runner_proto::master_placement::Stopped;
        let stopped = Stopped {
            project_id: "7f1d0f0e-0000-4000-8000-000000000001".into(),
            slug: "sid-growth".into(),
            name: "forge-master-sid-growth".into(),
            attempts: 6,
            error_kind: "ArgumentListTooLong".into(),
            first_at: 999_000,
            at: 1_000_000,
            detail: "`claude --bg` could not be run".into(),
        };
        let body = heartbeat_body(
            "1.0.0",
            None,
            &Conditions {
                master_placements: Some(runner_proto::master_placement::Report {
                    stopped: vec![stopped.clone()],
                    failing: vec![Stopped {
                        attempts: 2,
                        ..stopped
                    }],
                }),
                ..Conditions::default()
            },
        );
        assert_eq!(
            body["masterPlacements"],
            serde_json::json!({ "stopped": [{
                "projectId": "7f1d0f0e-0000-4000-8000-000000000001",
                "slug": "sid-growth",
                "name": "forge-master-sid-growth",
                "attempts": 6,
                "errorKind": "ArgumentListTooLong",
                "firstAt": 999_000,
                "at": 1_000_000,
                "detail": "`claude --bg` could not be run",
            }], "failing": [{
                "projectId": "7f1d0f0e-0000-4000-8000-000000000001",
                "slug": "sid-growth",
                "name": "forge-master-sid-growth",
                "attempts": 2,
                "errorKind": "ArgumentListTooLong",
                "firstAt": 999_000,
                "at": 1_000_000,
                "detail": "`claude --bg` could not be run",
            }] }),
            "{body}"
        );
        let clear = heartbeat_body(
            "1.0.0",
            None,
            &Conditions {
                master_placements: Some(Default::default()),
                ..Conditions::default()
            },
        );
        assert_eq!(
            clear["masterPlacements"],
            serde_json::json!({ "stopped": [], "failing": [] })
        );
        let quiet = heartbeat_body("1.0.0", None, &Conditions::default());
        assert!(quiet.get("masterPlacements").is_none(), "{quiet}");
    }

    #[test]
    fn a_box_that_cannot_confine_a_chat_says_so_and_why() {
        use runner_platform::confine::Availability;
        let caps = capabilities(&Availability::Unavailable("no bwrap".into()));
        assert_eq!(caps["confinedChat"], false, "{caps}");
        assert_eq!(caps["confinedChatNetwork"], false, "{caps}");
        assert_eq!(caps["confinedChatUnavailable"], "no bwrap", "{caps}");
        assert!(caps.get("computeSandbox").is_none(), "{caps}");
        let caps = capabilities(&Availability::Available);
        assert!(caps.get("computeSandbox").is_none(), "{caps}");
        assert_eq!(caps["confinedChat"], true, "{caps}");
        assert_eq!(caps["confinedChatNetwork"], true, "{caps}");
        assert!(caps.get("confinedChatUnavailable").is_none(), "{caps}");
        assert_eq!(caps["turnCredential"], true, "{caps}");
        assert_eq!(caps["followUpCredential"], true, "{caps}");
        assert_eq!(caps["confinedRuns"], true, "{caps}");
        let caps = capabilities(&Availability::Unavailable("no bwrap".into()));
        assert_eq!(caps["confinedRuns"], false, "{caps}");
    }

    /// REQ-75 r5: a box that confines says it shows a session its checkout by view and keeps a
    /// room's working copy; one that cannot confine says neither; both run host commands.
    #[test]
    fn a_box_says_which_support_room_grants_it_can_serve() {
        use runner_platform::confine::Availability;
        let caps = capabilities(&Availability::Available);
        assert_eq!(caps["chatCheckoutModes"], true, "{caps}");
        assert_eq!(caps["ownerCheckouts"], true, "{caps}");
        assert_eq!(caps["siblingCheckouts"], true, "{caps}");
        assert_eq!(caps["supportBuilds"], true, "{caps}");
        assert_eq!(caps["hostCommands"], true, "{caps}");
        assert_eq!(caps["opsReads"], true, "{caps}");
        assert_eq!(caps["paneSeats"], true, "{caps}");
        let caps = capabilities(&Availability::Unavailable("no bwrap".into()));
        assert_eq!(caps["chatCheckoutModes"], false, "{caps}");
        assert_eq!(caps["ownerCheckouts"], false, "{caps}");
        assert_eq!(caps["siblingCheckouts"], false, "{caps}");
        assert_eq!(caps["supportBuilds"], false, "{caps}");
        assert_eq!(caps["hostCommands"], true, "{caps}");
    }

    #[test]
    fn a_binary_the_box_cannot_resolve_rides_on_the_beat() {
        let conditions = Conditions {
            binaries: Some(vec![runner_proto::binaries::Missing::new(
                "node",
                "no `node` resolves".into(),
            )]),
            ..Conditions::default()
        };
        let body = heartbeat_body("1.0.0", None, &conditions);
        assert_eq!(
            body["binaries"],
            serde_json::json!({ "missing": [{ "name": "node", "detail": "no `node` resolves" }] })
        );
        let clear = Conditions {
            binaries: Some(Vec::new()),
            ..Conditions::default()
        };
        assert_eq!(
            heartbeat_body("1.0.0", None, &clear)["binaries"],
            serde_json::json!({ "missing": [] }),
            "a box that resolves everything sent no picture, so a fixed box kept its old report"
        );
        assert!(heartbeat_body("1.0.0", None, &Conditions::default())
            .get("binaries")
            .is_none());
    }

    #[test]
    fn an_answered_dialog_rides_inside_the_gate_only_when_there_is_one() {
        let gate = clear_gate();
        let quiet = Conditions {
            gate: Some(gate.clone()),
            ..Conditions::default()
        };
        assert!(heartbeat_body("1.0.0", None, &quiet)["gate"]
            .get("dialogs")
            .is_none());
        let answered = Conditions {
            gate: Some(gate),
            dialogs: vec![runner_proto::dialogs::Answered {
                project_id: Some("p".into()),
                count: 2,
                count_is_floor: false,
                first_at: Some(1),
                last_at: Some(2),
                last: Some("denied Bash: rm -rf x".into()),
                last_agent: None,
            }],
            ..Conditions::default()
        };
        assert_eq!(
            heartbeat_body("1.0.0", None, &answered)["gate"]["dialogs"],
            serde_json::json!([{ "projectId": "p", "count": 2, "countIsFloor": false,
                "firstAt": 1, "lastAt": 2, "last": "denied Bash: rm -rf x", "lastAgent": null }])
        );
    }

    fn clear_gate() -> runner_proto::gate::Condition {
        runner_proto::gate::Condition {
            verdict: runner_proto::gate::Verdict::Clear,
            count: 0,
            trimmed: false,
            first_at: None,
            last_at: None,
            window_ms: None,
            per_day: None,
            since_last_ms: None,
            last: None,
            by_reason: Vec::new(),
        }
    }

    /// ISS-1276: the device's box health rides the beat as `box`, exactly as measured, and a beat
    /// that measured nothing sends no `box` key, which core reads as "changes nothing".
    #[test]
    fn a_measured_box_health_rides_the_beat_and_an_unmeasured_one_sends_no_key() {
        let health = serde_json::json!({
            "memory": { "availableMb": 12288, "reserveMb": 16384 },
            "cpu": { "pressureSomeAvg10": 72.5, "ceiling": 60.0 },
            "disk": { "freeMb": 90000, "reserveMb": 20480 },
            "kvm": true,
            "modes": [],
            "held": [],
        });
        let conditions = Conditions {
            boxes: Some(health.clone()),
            ..Conditions::default()
        };
        assert_eq!(heartbeat_body("1.0.0", None, &conditions)["box"], health);
        let none = heartbeat_body("1.0.0", None, &Conditions::default());
        assert!(none.get("box").is_none(), "{none}");
    }

    /// ISS-946, ISS-1268 BR: core prints a channel agent's attach command from what the box says
    /// here, so each room's project rides on the beat, and a box running no rooms says nothing.
    #[test]
    fn a_box_s_connector_names_ride_in_its_capabilities_and_a_box_without_says_nothing() {
        let names = vec!["claude.ai Gmail".to_string(), "plugin:x:notion".to_string()];
        let body = heartbeat_body(
            "1.0.0",
            None,
            &Conditions {
                connectors: Some(names.clone()),
                ..Conditions::default()
            },
        );
        assert_eq!(body["capabilities"]["connectors"], serde_json::json!(names), "{body}");
        let none = heartbeat_body("1.0.0", None, &Conditions::default());
        assert!(none["capabilities"].get("connectors").is_none(), "{none}");
    }

    #[test]
    fn a_box_s_chat_rooms_ride_in_its_capabilities_and_a_box_without_says_nothing() {
        let rooms = serde_json::json!({ "sessions": { "s1": "p" } });
        let conditions = Conditions {
            chat_rooms: Some(rooms.clone()),
            ..Conditions::default()
        };
        let body = heartbeat_body("1.0.0", None, &conditions);
        assert_eq!(body["capabilities"]["chatRooms"], rooms, "{body}");
        assert!(body["capabilities"]["confinedChat"].is_boolean(), "{body}");
        let none = heartbeat_body("1.0.0", None, &Conditions::default());
        assert!(none["capabilities"].get("chatRooms").is_none(), "{none}");
    }

    #[test]
    fn a_disk_reading_rides_on_the_beat_and_core_refusing_it_is_carried_back() {
        let conditions = Conditions {
            disk: Some(vec![runner_proto::disk::Root::new(
                "/tmp",
                runner_proto::disk::Reading::Refused {
                    refused: "statvfs on /tmp answered EIO".into(),
                },
            )]),
            ..Conditions::default()
        };
        assert_eq!(
            heartbeat_body("1.0.0", None, &conditions)["disk"],
            serde_json::json!({ "roots": [{ "root": "/tmp", "refused": "statvfs on /tmp answered EIO" }] })
        );
        assert!(heartbeat_body("1.0.0", None, &Conditions::default())
            .get("disk")
            .is_none());
        let parsed: HeartbeatResponse = serde_json::from_value(serde_json::json!({
            "disk": { "accepted": false, "reason": "disk.roots: too many" }
        }))
        .unwrap();
        assert_eq!(
            gate_refusal(parsed.disk).as_deref(),
            Some("disk.roots: too many")
        );
    }

    #[test]
    fn core_refusing_the_binary_report_is_carried_back() {
        let parsed: HeartbeatResponse = serde_json::from_value(serde_json::json!({
            "binaries": { "accepted": false, "reason": "binaries.missing: too many" }
        }))
        .unwrap();
        assert_eq!(
            gate_refusal(parsed.binaries).as_deref(),
            Some("binaries.missing: too many")
        );
    }

    /// ISS-1066: the revisions core names ride back to the daemon whole, and a
    /// core that names none is told apart from one that names an empty set.
    #[test]
    fn the_orientation_revisions_core_names_are_carried_back() {
        let parsed: HeartbeatResponse = serde_json::from_value(serde_json::json!({
            "ok": true, "serverTime": "t",
            "orientations": { "p-1": "aa", "p-2": "bb" }
        }))
        .unwrap();
        let (time, answer) = answer_of(parsed);
        assert_eq!(time, "t");
        let want: Revisions = [("p-1".into(), "aa".into()), ("p-2".into(), "bb".into())].into();
        assert_eq!(answer.orientations, Some(want));
        assert_eq!(answer.refused, Refused::default());

        let older: HeartbeatResponse =
            serde_json::from_value(serde_json::json!({ "ok": true })).unwrap();
        assert_eq!(answer_of(older).1.orientations, None);
        let none_assigned: HeartbeatResponse =
            serde_json::from_value(serde_json::json!({ "orientations": {} })).unwrap();
        assert_eq!(
            answer_of(none_assigned).1.orientations,
            Some(Revisions::new())
        );
    }

    /// ISS-1358: the build core serves rides back on every beat, so the update
    /// loop checks again when it moves; a core older than that names none.
    #[test]
    fn the_runner_build_core_serves_is_carried_back() {
        let parsed: HeartbeatResponse = serde_json::from_value(serde_json::json!({
            "ok": true,
            "runnerRelease": { "version": "0.18.0-dev.10", "commit": "dd" }
        }))
        .unwrap();
        assert_eq!(
            answer_of(parsed).1.release,
            Some(ServedRelease {
                version: "0.18.0-dev.10".into(),
                commit: Some("dd".into()),
            })
        );
        let no_commit: HeartbeatResponse = serde_json::from_value(serde_json::json!({
            "runnerRelease": { "version": "0.17.143" }
        }))
        .unwrap();
        assert_eq!(
            answer_of(no_commit).1.release,
            Some(ServedRelease {
                version: "0.17.143".into(),
                commit: None,
            })
        );
        let older: HeartbeatResponse =
            serde_json::from_value(serde_json::json!({ "ok": true })).unwrap();
        assert_eq!(answer_of(older).1.release, None);
    }
}
