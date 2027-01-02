//! Which Claude Code login a pane starts under, named before it starts when it is not the box's
//! (ISS-2284 c77). A box is one account in one organisation: 2026-12-26 on sid-xeon-1, panes reading
//! another config dir saw another account and four masters froze at "This session belongs to another
//! account". Claude Code reads its config dir from `CLAUDE_CONFIG_DIR`, else `~/.claude`, and the
//! signed-in account from that dir's `.claude.json`, else `~/.claude.json` (`oauthAccount`).

use std::path::{Path, PathBuf};

/// The account and organisation a config dir is signed in as.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Login {
    pub account: String,
    pub account_id: String,
    pub org: String,
    pub org_id: String,
}

/// A config dir as a process reads it, and the login it holds where one is readable.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Seen {
    pub dir: PathBuf,
    pub login: Option<Login>,
}

/// The config dir `config_dir` (a `CLAUDE_CONFIG_DIR` value, empty read as unset) names under
/// `home`, and the file holding its signed-in account.
pub fn account_file(config_dir: Option<&str>, home: &Path) -> (PathBuf, PathBuf) {
    match config_dir.filter(|d| !d.is_empty()) {
        Some(d) => (PathBuf::from(d), Path::new(d).join(".claude.json")),
        None => (home.join(".claude"), home.join(".claude.json")),
    }
}

/// The login `file` records, or `None` where it holds none readable.
pub fn login_in(file: &Path) -> Option<Login> {
    let text = std::fs::read_to_string(file).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    let a = v.get("oauthAccount")?;
    let field = |k: &str| a.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let login = Login {
        account: field("emailAddress"),
        account_id: field("accountUuid"),
        org: field("organizationName"),
        org_id: field("organizationUuid"),
    };
    (!login.account_id.is_empty()).then_some(login)
}

/// What `config_dir` is signed in as, under `home`.
pub fn seen(config_dir: Option<&str>, home: &Path) -> Seen {
    let (dir, file) = account_file(config_dir, home);
    Seen {
        dir,
        login: login_in(&file),
    }
}

/// The line naming pane `pane` where it would start under another account or organisation than
/// the box's; `None` where both are one login, or either cannot be read.
pub fn named(pane: &str, the_box: &Seen, pane_seen: &Seen) -> Option<String> {
    let (b, p) = (the_box.login.as_ref()?, pane_seen.login.as_ref()?);
    if b.account_id == p.account_id && b.org_id == p.org_id {
        return None;
    }
    Some(format!(
        "pane `{pane}` would start under account {} in organisation {} (config dir {}), not the box's login, account {} in organisation {} (config dir {}): a Claude Code session started under one login stops at \"This session belongs to another account\" once the other reads it. Sign the box in once, or point the pane at {}",
        p.account,
        p.org,
        pane_seen.dir.display(),
        b.account,
        b.org,
        the_box.dir.display(),
        the_box.dir.display()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn signed(dir: &Path, account: &str, org: &str) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(
            dir.join(".claude.json"),
            serde_json::json!({ "oauthAccount": {
                "emailAddress": format!("{account}@example.test"),
                "accountUuid": format!("acc-{account}"),
                "organizationName": org,
                "organizationUuid": format!("org-{org}"),
            }})
            .to_string(),
        )
        .unwrap();
    }

    struct Scratch(PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_pane_reading_another_config_dir_signed_in_elsewhere_is_named_before_it_starts() {
        let root = Scratch(
            std::env::temp_dir().join(format!("forge-login-{}", uuid::Uuid::new_v4().simple())),
        );
        std::fs::create_dir_all(&root.0).unwrap();
        let home = root.0.as_path();
        std::fs::write(home.join(".claude.json"), "{}").unwrap();
        let (box_dir, other) = (home.join("box-login"), home.join("other-login"));
        signed(&box_dir, "ops", "Wingrutland");
        signed(&other, "guest", "Suvivors");
        let the_box = seen(box_dir.to_str(), home);

        let said = named("forge-job-1", &the_box, &seen(other.to_str(), home)).unwrap();
        for part in [
            "pane `forge-job-1`",
            "guest@example.test in organisation Suvivors",
            &format!("config dir {}", other.display()),
            "ops@example.test in organisation Wingrutland",
        ] {
            assert!(said.contains(part), "{part}: {said}");
        }

        assert_eq!(
            named("forge-job-2", &the_box, &seen(box_dir.to_str(), home)),
            None
        );
        // a dir with no login readable names nothing: no account is claimed that was not read
        assert_eq!(named("forge-job-3", &the_box, &seen(None, home)), None);
    }

    #[test]
    fn the_default_config_dir_reads_the_account_from_home() {
        let home = Path::new("/home/x");
        assert_eq!(
            account_file(Some(""), home),
            (home.join(".claude"), home.join(".claude.json"))
        );
        assert_eq!(
            account_file(Some("/d"), home),
            (PathBuf::from("/d"), PathBuf::from("/d/.claude.json"))
        );
    }
}
