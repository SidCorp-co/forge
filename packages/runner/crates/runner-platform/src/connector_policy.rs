//! Which MCP connectors an agent session on this box may carry (REQ-142).
//!
//! A connector is a server Claude Code loads into every session from outside the project: a
//! `claude.ai <Name>` connector the account exposes, a `plugin:<plugin>:<server>` server an installed
//! plugin brings, or a user-level server. Each one puts its tools and instructions into the
//! session's context whether or not the session calls it.
//!
//! A policy is an `allow` list (only these stay on), a `deny` list (these go off), or both (allow,
//! less deny). An entry is an exact connector name or a pattern where `*` stands for any run of
//! characters. The project's policy, when it declares one, replaces the runner's whole; the runner's
//! replaces the built-in default whole. Nothing merges, so the effective list is one a person can
//! read off a single source.

use serde::{Deserialize, Serialize};

/// Servers the runner itself places in a pane; a policy may not switch them off.
pub const RESERVED: &[&str] = &["forge"];

const NAME_MAX: usize = 200;
const ENTRIES_MAX: usize = 200;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectorPolicy {
    /// Only connectors matching one of these stay on. Absent: no allow list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow: Option<Vec<String>>,
    /// Connectors matching one of these go off. Absent: no deny list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deny: Option<Vec<String>>,
}

/// Where the effective policy came from, so a person can tell which one to edit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    /// The project document's `execution.connectors`.
    Project,
    /// This box's `[connectors]` in `config.toml`.
    Runner,
    /// Neither is set: the owner's starting list the runner ships with.
    BuiltIn,
}

impl Source {
    pub fn says(self) -> &'static str {
        match self {
            Source::Project => "the project's policy (execution.connectors)",
            Source::Runner => "this runner's policy ([connectors] in config.toml)",
            Source::BuiltIn => "the runner's built-in default",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Effective {
    pub source: Source,
    pub policy: ConnectorPolicy,
}

/// Connectors the owner keeps on (2026-12-21): the complement of [`builtin_default`] among what he
/// named. A test holds that none of these is matched by the default's deny list.
pub const OWNER_KEEP: &[&str] = &[
    "claude.ai SidHub Task",
    "claude.ai Gmail",
    "claude.ai Google Drive",
    "claude.ai Google Docs",
    "claude.ai Google Sheets",
    "claude.ai Figma",
    "claude.ai Shopify",
    "claude.ai WordPress.com",
    "claude.ai HyperFrames by HeyGen",
    "claude.ai ElevenLabs",
    "claude.ai Higgsfield AI",
];

/// The owner's off list (REQ-142 BC-4), which is the runner default until a runner or project says
/// otherwise. Exact names are the ones Claude Code reports on this box; the plugin forms are
/// patterns because the plugin name in the middle varies with what a box has installed.
pub fn builtin_default() -> ConnectorPolicy {
    let deny = [
        "claude.ai Asana",
        "claude.ai Atlassian",
        "claude.ai Box",
        "claude.ai Canva",
        "claude.ai DodgePrint",
        "claude.ai HubSpot",
        "claude.ai Intercom",
        "claude.ai Linear",
        "claude.ai Notion",
        "claude.ai Slack",
        "claude.ai Supabase",
        "claude.ai monday.com",
        "claude.ai Claude Data",
        "claude.ai Claude Docs",
        "claude.ai Claude Dashboards",
        "claude.ai Meetings",
        "claude.ai Keyword Tool*",
        "plugin:*:asana",
        "plugin:*:atlassian",
        "plugin:*:box",
        "plugin:*:canva",
        "plugin:*:hubspot",
        "plugin:*:intercom",
        "plugin:*:linear",
        "plugin:*:notion",
        "plugin:*:slack",
        "plugin:*:supabase",
        "plugin:*:monday",
        "plugin:claude-for-nonprofits:*",
    ];
    ConnectorPolicy {
        allow: None,
        deny: Some(deny.iter().map(|s| (*s).to_string()).collect()),
    }
}

/// The exact connector names the owner's lists carry (keep and off). The account's own claude.ai
/// connector list is served to Claude Code over the network and is not on disk, so a connector the
/// account has never connected here is otherwise unknowable offline; these are the ones a person
/// has already named, which a policy may therefore switch off or on.
pub fn owner_named() -> Vec<String> {
    let deny = builtin_default().deny.unwrap_or_default();
    OWNER_KEEP
        .iter()
        .map(|s| (*s).to_string())
        .chain(deny)
        .filter(|n| n.starts_with("claude.ai ") && !n.contains('*'))
        .collect()
}

impl ConnectorPolicy {
    /// A policy as a project document or a request body carries it. Anything else than an object
    /// with `allow` and/or `deny` string arrays is refused naming the field and the valid shape.
    pub fn from_value(v: &serde_json::Value) -> Result<Self, String> {
        if !v.is_object() {
            return Err(
                "a connector policy is an object with `allow` and/or `deny`, each a list of \
                 connector names"
                    .into(),
            );
        }
        let p: ConnectorPolicy = serde_json::from_value(v.clone()).map_err(|e| {
            format!(
                "a connector policy is an object with `allow` and/or `deny`, each a list of \
                 connector names ({e})"
            )
        })?;
        p.check_shape()?;
        Ok(p)
    }

    /// Every way a policy can be malformed, refused by name and with the valid shape.
    pub fn check_shape(&self) -> Result<(), String> {
        if self.allow.is_none() && self.deny.is_none() {
            return Err(
                "the policy names neither `allow` nor `deny`; give one of them (`deny: []` turns \
                 every connector on)"
                    .into(),
            );
        }
        for (field, list) in [("allow", &self.allow), ("deny", &self.deny)] {
            let Some(list) = list else { continue };
            if list.len() > ENTRIES_MAX {
                return Err(format!(
                    "`{field}` holds {} entries; at most {ENTRIES_MAX}",
                    list.len()
                ));
            }
            let mut seen = std::collections::HashSet::new();
            for name in list {
                if name.trim().is_empty() || name.trim() != name {
                    return Err(format!(
                        "`{field}` holds the entry {name:?}: a name is non-empty with no leading \
                         or trailing space"
                    ));
                }
                if name.chars().count() > NAME_MAX || name.chars().any(char::is_control) {
                    return Err(format!(
                        "`{field}` holds the entry {name:?}: a name is at most {NAME_MAX} characters, with no control characters"
                    ));
                }
                if !seen.insert(name.as_str()) {
                    return Err(format!("`{field}` names {name:?} twice"));
                }
                if field == "deny" && matches(name, "forge") {
                    return Err(format!(
                        "`{field}` entry {name:?} would switch off `forge`, the server the runner places in every pane"
                    ));
                }
            }
        }
        if let (Some(allow), Some(deny)) = (&self.allow, &self.deny) {
            if let Some(both) = allow.iter().find(|a| deny.contains(a)) {
                return Err(format!("{both:?} is in both `allow` and `deny`"));
            }
        }
        Ok(())
    }

    /// Whether `name` ends up switched off under this policy.
    pub fn switches_off(&self, name: &str) -> bool {
        if let Some(allow) = &self.allow {
            if !allow.iter().any(|p| matches(p, name)) {
                return true;
            }
        }
        self.deny
            .as_ref()
            .is_some_and(|deny| deny.iter().any(|p| matches(p, name)))
    }

    /// The connectors among `known` this policy switches off, sorted.
    pub fn disabled_among(&self, known: &[String]) -> Vec<String> {
        let mut off: Vec<String> = known
            .iter()
            .filter(|n| !RESERVED.contains(&n.as_str()) && self.switches_off(n))
            .cloned()
            .collect();
        off.sort();
        off.dedup();
        off
    }

    /// Refuses an entry that names no connector this box knows: an exact name that is not in
    /// `known`, or a pattern matching none. Silently matching nothing is how a typo reads as policy.
    pub fn check_known(&self, known: &[String]) -> Result<(), String> {
        for (field, list) in [("allow", &self.allow), ("deny", &self.deny)] {
            for entry in list.iter().flatten() {
                if !known.iter().any(|k| matches(entry, k)) {
                    return Err(format!(
                        "`{field}` entry {entry:?} matches no connector this box knows; known: {}",
                        if known.is_empty() {
                            "(none found)".to_string()
                        } else {
                            known.join(", ")
                        }
                    ));
                }
            }
        }
        Ok(())
    }
}

/// The policy a checkout of a project is placed under: the project's when it declares one, else
/// the runner's, else the built-in default.
pub fn effective(project: Option<ConnectorPolicy>, runner: Option<ConnectorPolicy>) -> Effective {
    match (project, runner) {
        (Some(policy), _) => Effective {
            source: Source::Project,
            policy,
        },
        (None, Some(policy)) => Effective {
            source: Source::Runner,
            policy,
        },
        (None, None) => Effective {
            source: Source::BuiltIn,
            policy: builtin_default(),
        },
    }
}

/// `pattern` against `name`, where `*` matches any run of characters (including none) and every
/// other character is literal.
pub fn matches(pattern: &str, name: &str) -> bool {
    let parts: Vec<&str> = pattern.split('*').collect();
    if parts.len() == 1 {
        return pattern == name;
    }
    let (first, last) = (parts[0], parts[parts.len() - 1]);
    if !name.starts_with(first) || name.len() < first.len() + last.len() || !name.ends_with(last) {
        return false;
    }
    let mut rest = &name[first.len()..name.len() - last.len()];
    for mid in &parts[1..parts.len() - 1] {
        match rest.find(mid) {
            Some(at) => rest = &rest[at + mid.len()..],
            None => return false,
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn names(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn a_pattern_matches_a_run_and_an_exact_name_only_itself() {
        assert!(matches(
            "plugin:claude-for-nonprofits:*",
            "plugin:claude-for-nonprofits:canva"
        ));
        assert!(matches("plugin:*:slack", "plugin:productivity:slack"));
        assert!(!matches("plugin:*:slack", "plugin:productivity:slack2"));
        assert!(matches("claude.ai Slack", "claude.ai Slack"));
        assert!(!matches("claude.ai Slack", "claude.ai Slack Enterprise"));
        assert!(!matches("a*b*c", "ab"));
        assert!(matches("a*b*c", "aXbYc"));
    }

    #[test]
    fn project_policy_wins_over_runner_which_wins_over_built_in() {
        let p = ConnectorPolicy {
            allow: Some(names(&["a"])),
            deny: None,
        };
        let r = ConnectorPolicy {
            allow: None,
            deny: Some(names(&["b"])),
        };
        assert_eq!(
            effective(Some(p.clone()), Some(r.clone())).source,
            Source::Project
        );
        assert_eq!(effective(Some(p.clone()), Some(r.clone())).policy, p);
        assert_eq!(effective(None, Some(r.clone())).source, Source::Runner);
        assert_eq!(effective(None, None).source, Source::BuiltIn);
    }

    #[test]
    fn allow_switches_off_everything_else_and_deny_only_what_it_names() {
        let known = names(&["x", "y", "z"]);
        let allow = ConnectorPolicy {
            allow: Some(names(&["x"])),
            deny: None,
        };
        assert_eq!(allow.disabled_among(&known), names(&["y", "z"]));
        let deny = ConnectorPolicy {
            allow: None,
            deny: Some(names(&["y"])),
        };
        assert_eq!(deny.disabled_among(&known), names(&["y"]));
        let both = ConnectorPolicy {
            allow: Some(names(&["x", "y"])),
            deny: Some(names(&["y"])),
        };
        assert_eq!(both.disabled_among(&known), names(&["y", "z"]));
        let none = ConnectorPolicy {
            allow: None,
            deny: Some(vec![]),
        };
        assert!(none.disabled_among(&known).is_empty());
    }

    #[test]
    fn the_built_in_default_keeps_every_connector_the_owner_keeps() {
        let d = builtin_default();
        for keep in OWNER_KEEP {
            assert!(!d.switches_off(keep), "{keep} is on the owner's keep list");
        }
        assert!(d.switches_off("claude.ai Slack"));
        assert!(d.switches_off("plugin:claude-for-nonprofits:benevity"));
        assert!(d.switches_off("claude.ai Keyword Tool: Free SEO Keyword Research"));
        assert!(!d.switches_off("claude.ai Google Slides"));
        assert!(!d.switches_off("sidcorp"));
        d.check_shape().unwrap();
    }

    #[test]
    fn a_malformed_policy_is_refused_by_name() {
        let bad = [
            (json!({}), "neither"),
            (json!({"allow": "x"}), "allow"),
            (json!({"deny": [1]}), "deny"),
            (json!({"deny": ["a"], "extra": 1}), "extra"),
            (json!({"deny": [""]}), "non-empty"),
            (json!({"deny": [" a"]}), "leading"),
            (json!({"deny": ["a", "a"]}), "twice"),
            (json!({"allow": ["a"], "deny": ["a"]}), "both"),
            (json!({"deny": ["forge"]}), "forge"),
            (json!({"deny": ["f*"]}), "forge"),
            (json!({"deny": ["forge", "x"]}), "forge"),
            (json!([]), "object"),
        ];
        for (v, says) in bad {
            let e = ConnectorPolicy::from_value(&v).unwrap_err();
            assert!(e.contains(says), "{v}: {e}");
        }
        assert!(ConnectorPolicy::from_value(&json!({"deny": []})).is_ok());
        // keeping everything on is not switching `forge` off
        assert!(ConnectorPolicy::from_value(&json!({"allow": ["*"]})).is_ok());
    }

    #[test]
    fn an_entry_matching_no_known_connector_is_refused_naming_it() {
        let known = names(&["claude.ai Slack", "plugin:a:b"]);
        let p = ConnectorPolicy {
            allow: None,
            deny: Some(names(&["claude.ai Slak"])),
        };
        let e = p.check_known(&known).unwrap_err();
        assert!(
            e.contains("claude.ai Slak") && e.contains("claude.ai Slack"),
            "{e}"
        );
        let ok = ConnectorPolicy {
            allow: None,
            deny: Some(names(&["plugin:*:b"])),
        };
        ok.check_known(&known).unwrap();
        let none = ConnectorPolicy {
            allow: None,
            deny: Some(names(&["nothing:*"])),
        };
        assert!(none.check_known(&known).is_err());
    }
}
