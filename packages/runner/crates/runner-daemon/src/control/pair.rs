//! A run over a paired project's repository: one this box is bound to in core, with its checkout
//! here (ISS-2333). The pair is that grant, never a key of the box's own.

use std::path::{Path, PathBuf};

use runner_transport::runners::MeRunner;
use runner_workspace::worktree::repository_of;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Paired {
    pub project_id: String,
    pub slug: String,
    pub checkout: PathBuf,
}

const NOT_ADMITTED: [&str; 2] = ["disabled", "draining"];

fn granted<'a>(rows: &'a [MeRunner], declaring: &'a str) -> impl Iterator<Item = Paired> + 'a {
    rows.iter()
        .filter(move |r| r.project_id != declaring && !NOT_ADMITTED.contains(&r.status.as_str()))
        .filter_map(move |r| {
            crate::dispatch::resolve_repo(rows, &Default::default(), &r.project_id)
                .ok()
                .map(|resolved| Paired {
                    project_id: r.project_id.clone(),
                    slug: resolved.slug,
                    checkout: resolved.repo_path,
                })
        })
}

pub(crate) async fn paired_by_repository(
    rows: &[MeRunner],
    declaring: &str,
    tree_repository: &Path,
) -> Option<Paired> {
    for paired in granted(rows, declaring) {
        if repository_of(&paired.checkout).await.ok().as_deref() == Some(tree_repository) {
            return Some(paired);
        }
    }
    None
}

pub(crate) fn paired_by_place(
    rows: &[MeRunner],
    declaring: &str,
    worktree: &Path,
    own: Option<&Path>,
) -> Option<Paired> {
    let at = spelled(worktree);
    let depth = |checkout: &Path| {
        let checkout = spelled(checkout);
        at.starts_with(&checkout)
            .then(|| checkout.components().count())
    };
    let own_depth = own.and_then(depth).unwrap_or(0);
    granted(rows, declaring)
        .filter_map(|p| depth(&p.checkout).map(|d| (d, p)))
        .filter(|(d, _)| *d > own_depth)
        .max_by_key(|(d, _)| *d)
        .map(|(_, p)| p)
}

fn spelled(path: &Path) -> PathBuf {
    let mut rest = Vec::new();
    let mut at = path;
    loop {
        if let Ok(real) = at.canonicalize() {
            return rest.iter().rev().fold(real, |p, c| p.join(c));
        }
        match (at.parent(), at.file_name()) {
            (Some(parent), Some(leaf)) => {
                rest.push(leaf.to_os_string());
                at = parent;
            }
            _ => return path.to_path_buf(),
        }
    }
}

pub(crate) fn said_over(paired: Option<&Paired>, opened: String) -> String {
    match paired {
        Some(p) => format!(
            "the run works in {}'s repository, its checkout at {}, and its close reads the run's \
             work there; {opened}",
            p.slug,
            p.checkout.display()
        ),
        None => opened,
    }
}

pub(crate) fn unpaired(
    worktree: &str,
    tree_repository: &Path,
    checkout: &Path,
    own_repository: &Path,
    why: &str,
) -> String {
    format!(
        "{worktree} is a worktree of the repository at {}, and this project's master works in {}, \
         a checkout of {}. A run works in its own project's repository, or in a paired project's: \
         one this box is bound to, with its checkout of that repository on this box. {why} To \
         allow the pair, bind this box to the project whose repository that is (its Runners \
         settings in Forge), then `forge-runner bind <its slug> --path <its checkout>`, and \
         declare again; or cut a tree of this project's own with `--cut <branch>`. Nothing was \
         recorded",
        tree_repository.display(),
        checkout.display(),
        own_repository.display(),
    )
}

#[cfg(test)]
#[path = "pair_tests.rs"]
mod tests;
