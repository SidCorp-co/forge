//! The capabilities this box retired with the panes they were minted for, kept beside the map by a
//! digest of the token, never the token, so a replaced pane's refused frame can say it was replaced,
//! when, and that it is not the master now (FB-1511, ISS-2284 c73).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::Minted;

/// How many retirements are kept; the oldest goes first.
const KEPT: usize = 64;

/// One retired capability: whom it was minted for and when this box retired it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Retired {
    pub session: String,
    pub project: String,
    pub slug: Option<String>,
    pub pane: String,
    /// When it was retired, in ms since the epoch.
    pub retired_at: i64,
}

impl Retired {
    /// When it was retired, as an RFC 3339 UTC time.
    pub fn at(&self) -> String {
        crate::head_read::rfc3339_utc(self.retired_at / 1000)
    }
}

fn digest(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

pub(super) fn path_beside(map: &Path) -> PathBuf {
    map.with_extension("retired.json")
}

fn load(at: &Path) -> HashMap<String, Retired> {
    std::fs::read_to_string(at)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

/// Record `gone` as retired at `now`, keeping the newest [`KEPT`]. A file that cannot be written
/// loses only these words: the refusal then reads as it did before it.
pub(super) fn note(map: &Path, gone: &[(String, Minted)], now: i64) {
    if gone.is_empty() {
        return;
    }
    let at = path_beside(map);
    let mut kept = load(&at);
    for (token, m) in gone {
        kept.insert(
            digest(token),
            Retired {
                session: m.session.clone(),
                project: m.project.clone(),
                slug: m.slug.clone(),
                pane: m.pane.clone(),
                retired_at: now,
            },
        );
    }
    let mut newest: Vec<_> = kept.into_iter().collect();
    newest.sort_by_key(|(_, r)| std::cmp::Reverse(r.retired_at));
    newest.truncate(KEPT);
    let body: HashMap<_, _> = newest.into_iter().collect();
    let written = serde_json::to_vec(&body)
        .map_err(std::io::Error::other)
        .and_then(|bytes| {
            let tmp = at.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
            super::write_private(&tmp, &bytes).and_then(|()| std::fs::rename(&tmp, &at))
        });
    if let Err(e) = written {
        tracing::warn!(
            "[control] the capabilities just retired could not be noted at {} ({e}); a frame from their panes is refused without saying they were replaced",
            at.display()
        );
    }
}

/// The retirement of `token`, where this box noted one.
pub(super) fn of(map: &Path, token: &str) -> Option<Retired> {
    load(&path_beside(map)).remove(&digest(token))
}
