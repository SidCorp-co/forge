use thiserror::Error;

/// One holder of an issue lease, as core names it (`issues/issue-lease.ts:LeaseRefusalHolder`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeaseHolder {
    /// The holding run session at core.
    pub session_id: String,
    /// The id the box that declared the holding run knows it by, where core has one.
    pub box_run_id: Option<String>,
}

#[derive(Debug, Error)]
pub enum Error {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("config error: {0}")]
    Config(String),

    /// A `401` from core; typed so callers prompt a re-login without string-matching `Other`.
    #[error("UNAUTHORIZED")]
    Unauthorized,

    /// Core named a constraint the sent bytes can never satisfy, so a sweep fails once, not for ever.
    // `said` is cut to one short line; the named constraints are what a reader of the log can act on
    #[error("{said} — refused: {}", .named.join("; "))]
    Malformed {
        /// The refusal as any other would read it, from `transport::status`.
        said: String,
        /// One line per constraint core named, `field: what it said`.
        named: Vec<String>,
    },

    /// A take refusal (`422`, or `409` for a lease): something outside the request holds the issues,
    /// so resending before that changes is a loop; a sweep slows its retry and says so once.
    #[error("{said}")]
    Held {
        /// The refusal as any other would read it, from `transport::status`.
        said: String,
        /// Core's refusal code, such as `ISSUE_BLOCKED`.
        code: String,
        /// `details.holders` on an `ISSUE_LEASE_HELD`; empty for every other hold.
        holders: Vec<LeaseHolder>,
    },

    /// `ISSUE_AT_REST`: no sweep lifts it, only a person moving the issue does.
    #[error("{said}")]
    AtRest {
        /// The refusal as any other would read it, from `transport::status`.
        said: String,
    },

    /// `REQUIREMENT_REVISION_NOT_CURRENT`: only a person accepting the revision lifts it.
    #[error("{said}")]
    Unagreed {
        /// Core's own sentences, naming the requirement and who may accept its revision.
        said: String,
    },

    /// Any other coded 4xx; a declaration is refused with it, so a declare never answers success
    /// while core refuses the run's session.
    #[error("{said}")]
    Refused {
        /// The refusal as any other would read it, from `transport::status`.
        said: String,
        /// Core's refusal code, such as `POLICY_UNDECLARED`.
        code: String,
    },

    /// A live agent's process is in the checkout: a release retries it rather than deciding it.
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
