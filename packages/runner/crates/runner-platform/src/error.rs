use thiserror::Error;

/// One holder of an issue lease, as core names it on an `ISSUE_LEASE_HELD` refusal
/// (`issues/issue-lease.ts:LeaseRefusalHolder`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeaseHolder {
    /// The holding run session at core.
    pub session_id: String,
    /// The id the box that declared the holding run knows it by, where core has one.
    pub box_run_id: Option<String>,
}

/// Crate-wide error type.
#[derive(Debug, Error)]
pub enum Error {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("config error: {0}")]
    Config(String),

    /// A `401` from core (bad/expired device token or wrong core_url). Callers
    /// match this variant to prompt a re-login — keep it typed rather than
    /// string-matching `Other` so the intent can't drift.
    #[error("UNAUTHORIZED")]
    Unauthorized,

    /// A refusal whose subject is the request's own shape: core named a
    /// constraint the bytes that were sent can never satisfy, so sending them
    /// again is a loop with no exit. A caller that sweeps a payload nothing
    /// between attempts changes matches this to fail once rather than for ever
    /// (ISS-1284). Typed for the same reason `Unauthorized` is.
    // `said` is cut to one short line, so a refusal whose detail opens with the
    // valid shape never reached the field that broke it; the named constraints
    // are what a reader of the log can act on
    #[error("{said} — refused: {}", .named.join("; "))]
    Malformed {
        /// The refusal as any other would read it, from `transport::status`.
        said: String,
        /// One line per constraint core named, `field: what it said`.
        named: Vec<String>,
    },

    /// Core answered a take refusal (`422`, or `409` for a lease): the issues are held by
    /// something that is not this request's shape and not this moment's luck, a `blocks` edge,
    /// an unapproved design, an unsettled contract wait, a new pattern awaiting its reviewer,
    /// another holder's lease or a live run holding a scope their designs meet. Sending
    /// the same declaration again before that changes is a loop, and sending it never is
    /// a stranded run, so a caller that sweeps matches this to slow its retry and say
    /// so once.
    #[error("{said}")]
    Held {
        /// The refusal as any other would read it, from `transport::status`.
        said: String,
        /// Core's refusal code, such as `ISSUE_BLOCKED`.
        code: String,
        /// Who core says holds the issues, where it names them (`details.holders` on an
        /// `ISSUE_LEASE_HELD`); empty for every other hold, and from a core before ISS-929.
        holders: Vec<LeaseHolder>,
    },

    /// Core refused the run because an issue it names is at rest: over, or parked on a person
    /// (`ISSUE_AT_REST`). No sweep lifts it, and core queues nothing behind it: only a person
    /// moving the issue does, after which the master declares again (FB-273).
    #[error("{said}")]
    AtRest {
        /// The refusal as any other would read it, from `transport::status`.
        said: String,
    },

    /// Core refused a building run because an issue's requirement has no current revision agreed
    /// (`REQUIREMENT_REVISION_NOT_CURRENT`). No sweep and no changed payload lifts it: only a
    /// person accepting the revision, whom core names, after which the master declares again
    /// (FB-1931).
    #[error("{said}")]
    Unagreed {
        /// Core's own sentences, naming the requirement and who may accept its revision.
        said: String,
    },

    /// Any other refusal core names by code with a 4xx that is not about the caller's token, the
    /// route, the moment or a hold: the world as core reads it refuses this request. A sweep sends
    /// it again as it would any failed call; a declaration is refused with it, so a declare never
    /// answers success while core refuses the run's session (FB-1931).
    #[error("{said}")]
    Refused {
        /// The refusal as any other would read it, from `transport::status`.
        said: String,
        /// Core's refusal code, such as `POLICY_UNDECLARED`.
        code: String,
    },

    /// A checkout refused because a live agent's process is living in it: the
    /// checkout is that agent's work for as long as it lives, so a release
    /// retries it rather than deciding it (ISS-1390). Typed so the release can
    /// tell it from a refusal no retry gets past.
    #[error("{0}")]
    AgentInTree(String),

    #[error("{0}")]
    Other(String),
}

pub type Result<T> = std::result::Result<T, Error>;

#[cfg(test)]
mod tests {
    use super::Error;

    #[test]
    fn a_malformed_refusal_prints_the_fields_core_named_not_only_its_cut_detail() {
        let e = Error::Malformed {
            said: "master-session/verdict 400 Bad Request: invalid body: { projectId: uuid, …"
                .into(),
            named: vec![
                "facts/nudge: Unrecognized key: \"BOGUS\"".into(),
                "facts/placement/now: Required".into(),
            ],
        };
        let printed = e.to_string();
        assert!(
            printed.contains("facts/nudge: Unrecognized key"),
            "{printed}"
        );
        assert!(
            printed.contains("; facts/placement/now: Required"),
            "{printed}"
        );
    }
}
