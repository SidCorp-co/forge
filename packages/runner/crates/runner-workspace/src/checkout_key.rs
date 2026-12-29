//! A checkout on this box is keyed by its project's id, never by the slug it was bound under
//! (ISS-2369).
//!
//! A runner before this one left a checkout's credential at `master/<slug>/forge-cli.json` and its
//! binding under `[bindings.<slug>]`, the slug the project carried when it was provisioned. A
//! project renamed after that kept both under the old slug, every pane started for it looked under
//! the new one, found no credential and went out as the box's stored PAT, which its fence refused
//! (galewshot, renamed from catalo, 2026-12-29). So the credential now sits at
//! `checkout/<project id>/forge-cli.json`; a file left under a slug is still found, through every
//! binding key that carries the project's id, and moved there; and each sweep re-keys a binding to
//! the slug core serves now, removing what the old slug left.

use std::path::{Path, PathBuf};

use runner_platform::config::Config;

use crate::mcp::config::{cli_borrow_path_in, legacy_cli_borrow_path_in};

/// Where a project's checkout credential was found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Found {
    /// At [`cli_borrow_path_in`], keyed by the project's id.
    ById(PathBuf),
    /// Where an earlier runner left it, under the slug `slug`.
    Legacy { slug: String, path: PathBuf },
}

impl Found {
    pub fn path(&self) -> &Path {
        match self {
            Self::ById(p) | Self::Legacy { path: p, .. } => p,
        }
    }
}

/// What was looked for when no checkout credential was found: the project, the slug a pane is
/// started under, the bindings that carry the project's id, and every path read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Looked {
    pub project_id: String,
    pub slug: String,
    /// The `[bindings.<key>]` keys in config.toml carrying the project's id.
    pub bindings: Vec<String>,
    pub paths: Vec<PathBuf>,
    /// Why config.toml could not be read, where it could not: the bindings are then unknown.
    pub config_unread: Option<String>,
}

impl Looked {
    fn bindings_clause(&self) -> String {
        match (&self.config_unread, self.bindings.as_slice()) {
            (Some(why), _) => format!(
                "config.toml could not be read ({why}), so which binding carries it is unknown"
            ),
            (None, []) => format!(
                "no binding in config.toml carries project id {}",
                self.project_id
            ),
            (None, keys) => format!(
                "config.toml binds it as {}",
                keys.iter()
                    .map(|k| format!("[bindings.{k}]"))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
        }
    }

    fn paths_clause(&self) -> String {
        self.paths
            .iter()
            .map(|p| p.display().to_string())
            .collect::<Vec<_>>()
            .join(", ")
    }

    /// The journal's line: which project, slug and bindings, and where it looked.
    pub fn says(&self) -> String {
        format!(
            "no checkout credential for project {} (slug {}): {}, and none of {} exists. Its panes' `forge-runner api` and `forge` CLI go out as this box's stored PAT, which reaches only the projects it was minted for and is refused by name elsewhere. Re-provision the checkout, or `forge-runner bind {} --path <checkout>`",
            self.project_id,
            self.slug,
            self.bindings_clause(),
            self.paths_clause(),
            self.slug
        )
    }

    /// The section a master pane's brief carries, so the pane reads why its CLI calls are refused
    /// rather than meeting the refusal with no cause.
    pub fn brief(&self) -> String {
        format!(
            "\n## This pane has no checkout credential\n\nThis box holds no checkout credential for \
project {} (slug `{}`): {}, and none of {} exists. So `${}` is unset in this pane, and its \
`forge-runner api` and `forge` CLI go out as this box's stored PAT, which reaches only the projects \
it was minted for: a refusal such as `PAT_PROJECT_OUTSIDE_FENCE` on this project is this, not a \
grant the project lacks. Ask the box's operator to re-provision the checkout or run `forge-runner \
bind {} --path <checkout>`; the next pane this box starts carries the credential.\n",
            self.project_id,
            self.slug,
            self.bindings_clause(),
            self.paths_clause(),
            crate::mcp::config::CLI_BORROW_VAR,
            self.slug
        )
    }
}

/// The checkout credential of `project_id`, started under `slug`, in the daemon config directory
/// `base`: by id first, then under `slug` and every binding key carrying the id, as an earlier
/// runner left it. Reads only.
pub fn locate(base: &Path, project_id: &str, slug: &str) -> Result<Found, Looked> {
    let (bindings, config_unread) = match Config::load_in(base) {
        Ok(cfg) => (cfg.binding_keys_of(project_id), None),
        Err(e) => (Vec::new(), Some(e.to_string())),
    };
    locate_among(base, project_id, slug, &bindings).map_err(|paths| Looked {
        project_id: project_id.to_string(),
        slug: slug.to_string(),
        bindings,
        paths,
        config_unread,
    })
}

/// [`locate`] over the binding keys `bindings`; `Err` holds every path read.
fn locate_among(
    base: &Path,
    project_id: &str,
    slug: &str,
    bindings: &[String],
) -> Result<Found, Vec<PathBuf>> {
    let by_id = cli_borrow_path_in(base, project_id);
    if by_id.is_file() {
        return Ok(Found::ById(by_id));
    }
    let mut looked = vec![by_id];
    for key in std::iter::once(slug).chain(bindings.iter().map(String::as_str)) {
        let path = legacy_cli_borrow_path_in(base, key);
        if looked.contains(&path) {
            continue;
        }
        if path.is_file() {
            return Ok(Found::Legacy {
                slug: key.to_string(),
                path,
            });
        }
        looked.push(path);
    }
    Err(looked)
}

/// Move a credential found under a slug to its project's id, answering where it now is and the
/// journal's line about the move. A move that fails leaves the file where it was, which is still
/// handed to the pane, and says why.
pub fn adopt(base: &Path, project_id: &str, found: Found) -> (PathBuf, Option<String>) {
    let Found::Legacy { slug, path } = found else {
        return (found.path().to_path_buf(), None);
    };
    let to = cli_borrow_path_in(base, project_id);
    let moved = to
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| std::fs::rename(&path, &to));
    match moved {
        Ok(()) => (
            to.clone(),
            Some(format!(
                "moved project {project_id}'s checkout credential from {} (left under the slug {slug}) to {}, where it is keyed by the project's id",
                path.display(),
                to.display()
            )),
        ),
        Err(e) => {
            let said = format!(
                "project {project_id}'s checkout credential is still at {} (left under the slug {slug}) and could not be moved to {} ({e}); panes are handed it where it is",
                path.display(),
                to.display()
            );
            (path, Some(said))
        }
    }
}

/// What one sweep's [`follow_renames`] did and found.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Followed {
    /// What it changed: a binding re-keyed, a credential moved, an old-slug file removed.
    pub changed: Vec<String>,
    /// What it could not do, and every binding naming a path that does not exist, by name.
    pub problems: Vec<String>,
}

/// Bring this box's bindings and checkout credentials, in the daemon config directory `base`, to
/// the slugs core serves now: `served` is each assigned project's `(id, slug)`. A binding carrying
/// a project's id under another key is re-keyed to the served slug, its credential moved to the
/// project's id, and every file left under an old slug removed. Every binding whose checkout path
/// does not exist is named, renamed or not.
pub fn follow_renames(base: &Path, served: &[(&str, &str)]) -> Followed {
    let mut out = Followed::default();
    let mut cfg = match Config::load_in(base) {
        Ok(cfg) => cfg,
        Err(e) => {
            out.problems.push(format!(
                "config.toml could not be read ({e}), so no binding was checked against the slugs core serves"
            ));
            return out;
        }
    };
    let mut rekeyed = false;
    for &(project_id, slug) in served {
        let keys = cfg.binding_keys_of(project_id);
        let found = locate_among(base, project_id, slug, &keys).is_ok();
        if let Ok(found) = locate_among(base, project_id, slug, &keys) {
            if let (_, Some(said)) = adopt(base, project_id, found) {
                out.changed.push(said);
            }
        }
        // a leftover is removed, and the binding re-keyed, only once the id-keyed copy stands: a
        // move that failed never costs the project its only credential, nor the binding key that
        // still leads a pane to it
        let by_id = cli_borrow_path_in(base, project_id).is_file();
        if found && !by_id {
            out.problems.push(format!(
                "project {project_id}'s checkout credential could not be keyed by its id, so its binding stays under {} until a sweep can move it",
                keys.join(", ")
            ));
            continue;
        }
        for key in keys
            .iter()
            .chain(std::iter::once(&slug.to_string()))
            .filter(|_| by_id)
        {
            let left = legacy_cli_borrow_path_in(base, key);
            match std::fs::remove_file(&left) {
                Ok(()) => out.changed.push(format!(
                    "removed {}, a checkout credential project {project_id} left under the slug {key}",
                    left.display()
                )),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => out.problems.push(format!(
                    "{} (project {project_id}'s credential under the slug {key}) could not be removed: {e}",
                    left.display()
                )),
            }
        }
        if keys.is_empty() || keys == [slug] {
            continue;
        }
        let keep = keys
            .iter()
            .find(|k| k.as_str() == slug)
            .or_else(|| keys.iter().find(|k| cfg.bindings[*k].repo_path.exists()))
            .unwrap_or(&keys[0])
            .clone();
        let binding = cfg.bindings[&keep].clone();
        let removed = cfg.bind_checkout(slug, binding);
        rekeyed = true;
        out.changed.push(format!(
            "re-keyed project {project_id}'s binding to its slug {slug} from {}",
            removed
                .iter()
                .map(|k| format!("[bindings.{k}]"))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    if rekeyed {
        if let Err(e) = cfg.save_in(base) {
            out.problems.push(format!(
                "config.toml could not be written ({e}), so the bindings stay under their old slugs until the next sweep"
            ));
        }
    }
    let mut gone: Vec<(&String, &runner_platform::config::Binding)> = cfg
        .bindings
        .iter()
        .filter(|(_, b)| !b.repo_path.exists())
        .collect();
    gone.sort_by(|a, b| a.0.cmp(b.0));
    for (key, b) in gone {
        out.problems.push(format!(
            "[bindings.{key}] (project {}) names the checkout {}, which does not exist on this box: its jobs and master have no checkout here until it is re-bound (`forge-runner bind {key} --path <checkout>`)",
            b.project_id.as_deref().unwrap_or("with no id"),
            b.repo_path.display()
        ));
    }
    out
}

#[cfg(test)]
#[path = "checkout_key_tests.rs"]
mod tests;
