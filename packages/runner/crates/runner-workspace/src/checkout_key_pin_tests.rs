//! ISS-2405: a checkout's own settings pin of `$FORGE_BORROW_FROM`, settled before a session starts.

use super::{settle, unreadable};
use crate::mcp::config::CLI_BORROW_VAR;
use serde_json::json;
use std::path::{Path, PathBuf};

struct Checkout(PathBuf);

impl Checkout {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("forge-pin-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join(".claude")).unwrap();
        Self(dir)
    }

    fn settings(&self, name: &str, body: serde_json::Value) {
        std::fs::write(self.0.join(".claude").join(name), body.to_string()).unwrap();
    }

    fn local_pin(&self) -> Option<String> {
        let text = std::fs::read_to_string(self.0.join(".claude/settings.local.json")).ok()?;
        let v: serde_json::Value = serde_json::from_str(&text).unwrap();
        v["env"][CLI_BORROW_VAR].as_str().map(str::to_string)
    }
}

impl Drop for Checkout {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

const HANDED: &str = "/box/xdg/forge-runner/checkouts/id/forge-cli.json";
const OLD: &str = "/box/xdg/forge-runner/master/agenfold/forge-cli.json";

#[test]
fn a_local_pin_naming_another_path_is_rewritten_to_the_handed_one_and_said() {
    let c = Checkout::new();
    c.settings(
        "settings.local.json",
        json!({ "env": { CLI_BORROW_VAR: OLD } }),
    );
    let s = settle(&c.0, Some(Path::new(HANDED)));
    assert_eq!(c.local_pin().as_deref(), Some(HANDED));
    let said = s.said.unwrap();
    assert!(said.contains(OLD) && said.contains(HANDED), "{said}");
    let e = s.effective.unwrap();
    assert_eq!(e.path, Path::new(HANDED));
    assert!(e.origin.contains("settings.local.json"), "{}", e.origin);
}

#[test]
fn a_shared_pin_is_overridden_in_the_local_file_and_a_matching_pin_is_left_unsaid() {
    let c = Checkout::new();
    c.settings("settings.json", json!({ "env": { CLI_BORROW_VAR: OLD } }));
    c.settings("settings.local.json", json!({ "hooks": {} }));
    let s = settle(&c.0, Some(Path::new(HANDED)));
    assert_eq!(c.local_pin().as_deref(), Some(HANDED));
    assert!(s.said.unwrap().contains("settings.json"));
    let again = settle(&c.0, Some(Path::new(HANDED)));
    assert_eq!(again.said, None);
}

#[test]
fn no_pin_and_nothing_handed_leave_the_checkout_as_it_was() {
    let c = Checkout::new();
    let s = settle(&c.0, Some(Path::new(HANDED)));
    assert_eq!(s.said, None);
    assert!(s
        .effective
        .unwrap()
        .origin
        .contains("handed by this runner"));
    assert!(!c.0.join(".claude/settings.local.json").exists());
    c.settings(
        "settings.local.json",
        json!({ "env": { CLI_BORROW_VAR: OLD } }),
    );
    let s = settle(&c.0, None);
    assert_eq!(s.said, None);
    assert_eq!(c.local_pin().as_deref(), Some(OLD));
    assert_eq!(s.effective.unwrap().path, Path::new(OLD));
}

#[test]
fn a_pin_that_cannot_be_corrected_is_said_and_stays_the_effective_path() {
    let c = Checkout::new();
    c.settings(
        "settings.local.json",
        json!({ "env": { CLI_BORROW_VAR: OLD } }),
    );
    std::fs::create_dir_all(c.0.join(".claude/settings.local.json.pin.tmp")).unwrap();
    let s = settle(&c.0, Some(Path::new(HANDED)));
    assert!(s.said.unwrap().contains("could not be corrected"));
    let e = s.effective.unwrap();
    assert_eq!(e.path, Path::new(OLD));
    assert!(e.origin.contains("settings.local.json"));
}

#[test]
fn a_missing_or_unreadable_credential_is_named_unreadable() {
    let c = Checkout::new();
    let file = c.0.join("forge-cli.json");
    assert!(unreadable(&file).is_some());
    std::fs::write(&file, "{}").unwrap();
    assert!(unreadable(&file).is_none());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o000)).unwrap();
        if std::fs::read(&file).is_err() {
            assert!(unreadable(&file).is_some());
        }
    }
}
