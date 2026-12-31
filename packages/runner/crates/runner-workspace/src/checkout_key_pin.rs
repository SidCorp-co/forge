//! Claude Code applies a checkout's settings `env` block over a pane's environment, so a pin of a
//! moved credential beat the path this runner hands (ISS-2405, FB-1842).

use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::mcp::config::CLI_BORROW_VAR;

const LOCAL: &str = ".claude/settings.local.json";
const SHARED: &str = ".claude/settings.json";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Effective {
    pub path: PathBuf,
    pub origin: String,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Settled {
    pub said: Option<String>,
    pub effective: Option<Effective>,
}

pub fn settle(cwd: &Path, handed: Option<&Path>) -> Settled {
    let local_file = cwd.join(LOCAL);
    let shared_file = cwd.join(SHARED);
    let local = read_settings(&local_file);
    let local_pin = local.as_ref().and_then(pin_in);
    let shared_pin = read_settings(&shared_file).as_ref().and_then(pin_in);
    let mut said = None;
    let mut pinned = local_pin.clone().map(|p| (p, &local_file));
    if let (Some(handed), Some(root)) = (handed, local) {
        let stale = match (&local_pin, &shared_pin) {
            (Some(pin), _) => Some((pin.clone(), &local_file)),
            (None, Some(pin)) => Some((pin.clone(), &shared_file)),
            (None, None) => None,
        };
        if let Some((was, file)) = stale.filter(|(was, _)| was.as_path() != handed) {
            match write_pin(&local_file, root, handed) {
                Ok(()) => {
                    pinned = Some((handed.to_path_buf(), &local_file));
                    said = Some(format!(
                        "{} pinned ${CLI_BORROW_VAR} to {} in its env block, which Claude Code applies over the environment this runner hands; {} now pins {}, the path the session is handed",
                        file.display(),
                        was.display(),
                        local_file.display(),
                        handed.display()
                    ));
                }
                Err(e) => {
                    said = Some(format!(
                        "{} pins ${CLI_BORROW_VAR} to {} in its env block, which Claude Code applies over the {} this runner hands, and it could not be corrected: {e}",
                        file.display(),
                        was.display(),
                        handed.display()
                    ));
                }
            }
        }
    }
    let pinned = pinned.or_else(|| shared_pin.map(|p| (p, &shared_file)));
    let effective = match (pinned, handed) {
        (Some((path, file)), _) => Some(Effective {
            path,
            origin: format!(
                "pinned in {}'s env block, which Claude Code applies over the pane's environment",
                file.display()
            ),
        }),
        (None, Some(handed)) => Some(Effective {
            path: handed.to_path_buf(),
            origin: format!(
                "handed by this runner in ${CLI_BORROW_VAR}, as the checkout credential it keeps for the project"
            ),
        }),
        (None, None) => None,
    };
    Settled { said, effective }
}

pub fn unreadable(path: &Path) -> Option<std::io::Error> {
    std::fs::read(path).err()
}

fn read_settings(file: &Path) -> Option<Map<String, Value>> {
    let text = std::fs::read_to_string(file).ok()?;
    match serde_json::from_str::<Value>(&text).ok()? {
        Value::Object(root) => Some(root),
        _ => None,
    }
}

fn pin_in(root: &Map<String, Value>) -> Option<PathBuf> {
    root.get("env")?
        .get(CLI_BORROW_VAR)?
        .as_str()
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
}

fn write_pin(file: &Path, mut root: Map<String, Value>, handed: &Path) -> std::io::Result<()> {
    let mut env = root
        .get("env")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    env.insert(
        CLI_BORROW_VAR.into(),
        Value::String(handed.to_string_lossy().into_owned()),
    );
    root.insert("env".into(), Value::Object(env));
    let body = serde_json::to_string_pretty(&Value::Object(root)).map_err(std::io::Error::other)?;
    let tmp = file.with_extension("json.pin.tmp");
    std::fs::write(&tmp, body)?;
    std::fs::rename(&tmp, file).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

#[cfg(test)]
#[path = "checkout_key_pin_tests.rs"]
mod tests;
