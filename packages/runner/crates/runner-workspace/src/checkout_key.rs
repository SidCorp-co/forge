//! A checkout on this box is keyed by its project's id, never by the slug it was bound under (ISS-2369).

use std::path::{Path, PathBuf};

use runner_platform::config::Config;

use crate::mcp::config::{cli_borrow_path_in, legacy_cli_borrow_path_in};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Found {
    ById(PathBuf),
    Legacy { slug: String, path: PathBuf },
}

impl Found {
    pub fn path(&self) -> &Path {
        match self {
            Self::ById(p) | Self::Legacy { path: p, .. } => p,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Looked {
    pub project_id: String,
    pub slug: String,
    pub bindings: Vec<String>,
    pub paths: Vec<PathBuf>,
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

pub fn adopt(base: &Path, project_id: &str, found: Found) -> (PathBuf, Option<String>) {
    let Found::Legacy { slug, path } = found else {
        return (found.path().to_path_buf(), None);
    };
    let to = cli_borrow_path_in(base, project_id);
    let moved = to
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| move_leaving_link(&path, &to));
    match moved {
        Ok(linked) => (
            to.clone(),
            Some(format!(
                "moved project {project_id}'s checkout credential from {} (left under the slug {slug}) to {}, where it is keyed by the project's id{}",
                path.display(),
                to.display(),
                if linked {
                    ", leaving a link at the old path for the panes already handed it"
                } else {
                    ""
                }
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

/// `from` moved to `to`, with a link left at `from` for a pane already handed that path (ISS-2386):
/// whether the link stands.
fn move_leaving_link(from: &Path, to: &Path) -> std::io::Result<bool> {
    #[cfg(unix)]
    if std::fs::hard_link(from, to).is_ok() {
        return Ok(link_over(to, from).is_ok());
    }
    std::fs::rename(from, to)?;
    Ok(link_over(to, from).is_ok())
}

/// `at` replaced in one rename by a link to `target`, so a reader of `at` never finds it missing.
#[cfg(unix)]
fn link_over(target: &Path, at: &Path) -> std::io::Result<()> {
    let tmp = at.with_extension(format!("link.{}", std::process::id()));
    let _ = std::fs::remove_file(&tmp);
    std::os::unix::fs::symlink(target, &tmp)?;
    std::fs::rename(&tmp, at).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

#[cfg(not(unix))]
fn link_over(_target: &Path, _at: &Path) -> std::io::Result<()> {
    Err(std::io::ErrorKind::Unsupported.into())
}

/// The credential a project left under the slug `key`, once its id-keyed copy stands: removed where
/// no live pane names it, else kept as a link to that copy, so the one credential has one live path
/// and a pane placed before the move keeps reading the path it was handed until it ends.
pub(crate) fn settle_leftover(
    base: &Path,
    project_id: &str,
    key: &str,
    handed: &dyn Fn(&Path) -> Option<bool>,
) -> Result<Option<String>, String> {
    let left = legacy_cli_borrow_path_in(base, key);
    let to = cli_borrow_path_in(base, project_id);
    let Ok(meta) = std::fs::symlink_metadata(&left) else {
        return Ok(None);
    };
    let remove = |why: &str| {
        match std::fs::remove_file(&left) {
        Ok(()) => Ok(Some(format!(
            "removed {}, a checkout credential project {project_id} left under the slug {key}, as {why}",
            left.display()
        ))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!(
            "{} (project {project_id}'s credential under the slug {key}) could not be removed: {e}",
            left.display()
        )),
    }
    };
    if handed(&left) == Some(false) {
        return remove("no live pane on this box names it");
    }
    if meta.file_type().is_symlink() && same_file(&left, &to) {
        return Ok(None);
    }
    match link_over(&to, &left) {
        Ok(()) => Ok(Some(format!(
            "left {} as a link to {}, as a live pane on this box may name it (project {project_id}, slug {key})",
            left.display(),
            to.display()
        ))),
        Err(e) if e.kind() == std::io::ErrorKind::Unsupported => {
            remove("this platform keeps no link")
        }
        Err(e) => Err(format!(
            "{} (project {project_id}'s credential under the slug {key}) could not be made a link to {}: {e}",
            left.display(),
            to.display()
        )),
    }
}

fn same_file(a: &Path, b: &Path) -> bool {
    matches!(
        (std::fs::canonicalize(a), std::fs::canonicalize(b)),
        (Ok(a), Ok(b)) if a == b
    )
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Followed {
    pub changed: Vec<String>,
    pub problems: Vec<String>,
}

pub fn follow_renames(base: &Path, served: &[(&str, &str)]) -> Followed {
    let live = handed::Live::default();
    follow_renames_with(base, served, &|p| live.names(p))
}

fn follow_renames_with(
    base: &Path,
    served: &[(&str, &str)],
    handed: &dyn Fn(&Path) -> Option<bool>,
) -> Followed {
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
        // a leftover goes, and the binding is re-keyed, only once the id-keyed copy stands: a failed
        // move never costs the project its only credential nor the key that leads a pane to it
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
            match settle_leftover(base, project_id, key, handed) {
                Ok(said) => out.changed.extend(said),
                Err(problem) => out.problems.push(problem),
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

#[path = "checkout_key_handed.rs"]
pub mod handed;

#[cfg(test)]
#[path = "checkout_key_tests.rs"]
mod tests;
