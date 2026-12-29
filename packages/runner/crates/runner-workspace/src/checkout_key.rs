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

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Followed {
    pub changed: Vec<String>,
    pub problems: Vec<String>,
}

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
