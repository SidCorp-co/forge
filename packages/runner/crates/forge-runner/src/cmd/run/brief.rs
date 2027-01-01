//! `run brief <run id>` — the message a master dispatches a declared run with, generated rather than
//! typed: the facts a run cannot read for itself at the moment it starts, and nothing else.
//!
//! Every fact has one source. The run, its tree and its issues come from this box's ledger, which
//! `run declare` wrote; the base branch and the issues' ids from the project's core; what the other
//! trees hold from git, read now against `origin/<baseBranch>`. Never against `origin/HEAD`: that
//! records the remote's default, which on a project whose base is another branch reports every file
//! the two branches differ by as held (ISS-294, from the ISS-253 run that skipped its changelog).
//!
//! A remote that holds no base branch yet (a greenfield repo) is briefed, and says so; a base the
//! remote has but this checkout has not fetched, and a remote that cannot be read, are refused.

use std::path::{Path, PathBuf};
use std::process::Command;

use runner_core::ledger::{Ledger, TreeOrigin};
use runner_transport::CoreClient;
use serde_json::Value;

use crate::cmd::api::get_json;

/// The method a dispatched run reads, as `forge-runner api` takes the path.
pub const METHOD: &str = "forge-runner api guides/issue-flow.md";

/// One worktree as `git worktree list --porcelain` names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tree {
    pub path: PathBuf,
    pub head: Option<String>,
    pub branch: Option<String>,
    /// git has it marked prunable: its directory is gone.
    pub prunable: bool,
}

/// What one other tree holds against the base, `None` for a reading git would not give — which is
/// not the same as empty, and is said as `not read`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Held {
    pub tree: Tree,
    pub keys: Vec<String>,
    pub committed: Option<Vec<String>>,
    pub uncommitted: Option<Vec<String>>,
}

/// Everything the brief says, read before a line of it is written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Facts {
    pub run_id: String,
    pub issues: Vec<(String, String)>,
    /// The requirement a judge run judges at the requirement, in place of any issue (ISS-735).
    pub requirements: Vec<String>,
    pub request: Option<String>,
    pub project_slug: String,
    pub project_id: String,
    pub base: String,
    /// The base's commit, `None` when the remote holds no base branch yet.
    pub base_sha: Option<String>,
    pub tree: Tree,
    /// Whether the tree stood before the run was declared, or was cut for it (ISS-1016).
    pub tree_origin: TreeOrigin,
    pub others: Vec<Held>,
}

fn short(sha: &str) -> &str {
    sha.get(..9).unwrap_or(sha)
}

/// Who holds a tree, each fact under its own label: issue keys and a branch
/// in one unlabelled bracket read as one list (ISS-294's judge).
fn holder(h: &Held) -> String {
    let mut who = Vec::new();
    match h.keys.as_slice() {
        [] => {}
        [one] => who.push(format!("issue {one}")),
        many => who.push(format!("issues {}", many.join(", "))),
    }
    who.push(match &h.tree.branch {
        Some(b) => format!("branch {b}"),
        None => "detached HEAD".to_string(),
    });
    who.join(" · ")
}

fn held_line(h: &Held) -> String {
    let who = holder(h);
    if h.tree.prunable {
        return format!(
            "  {} ({who}): not read: the directory is gone",
            h.tree.path.display()
        );
    }
    let part = |label: &str, files: &Option<Vec<String>>| match files {
        None => Some(format!("{label}: not read")),
        Some(f) if f.is_empty() => None,
        Some(f) => Some(format!("{label}: {}", f.join(", "))),
    };
    let parts: Vec<String> = [
        part("committed", &h.committed),
        part("uncommitted", &h.uncommitted),
    ]
    .into_iter()
    .flatten()
    .collect();
    let said = if parts.is_empty() {
        "nothing held".to_string()
    } else {
        parts.join("; ")
    };
    format!("  {} ({who}): {said}", h.tree.path.display())
}

/// The brief's text. A pure function of the readings, so every line it can say is testable without
/// a box, a core or a repository.
pub fn compose(f: &Facts) -> String {
    let mut lines = Vec::new();
    for (key, id) in &f.issues {
        lines.push(format!("{key} · issue {id}"));
    }
    for req in &f.requirements {
        lines.push(format!(
            "{req} · worked at the requirement: no issue is taken; verdicts on its criteria are a `qa` or `reviewer` run's"
        ));
    }
    if let Some(request) = &f.request {
        lines.push(format!(
            "Room request {request} · answered with no issue: the deliverable changes no code or config, and the run's close says what was delivered (`run close <run> --reason`)"
        ));
    }
    lines.push(format!("Project: {} · {}", f.project_slug, f.project_id));
    lines.push(format!("Run: {} (declared on this box)", f.run_id));
    // The run exports this line as it stands, so every tracker call it makes names the run
    // (`x-forge-run`, read by the plugin's tracker) and `judge-login --run` has the id to take.
    lines.push(format!("FORGE_RUN={}", f.run_id));
    lines.push(format!(
        "Tree: {} · branch {} · head {}",
        f.tree.path.display(),
        f.tree.branch.as_deref().unwrap_or("detached"),
        f.tree.head.as_deref().map(short).unwrap_or("none")
    ));
    lines.push(format!(
        "Tree origin: {} — {}",
        f.tree_origin.wire(),
        f.tree_origin.fate()
    ));
    match &f.base_sha {
        Some(sha) => {
            lines.push(format!(
                "Base branch: {} (the project's baseBranch); held trees read against origin/{} at {}",
                f.base,
                f.base,
                short(sha)
            ));
            if f.others.is_empty() {
                lines.push(
                    "Held by the other trees: there are no other trees in this checkout.".into(),
                );
            } else {
                lines.push(
                    "Held by the other trees, read now — committed against the base, and uncommitted:"
                        .into(),
                );
                lines.extend(f.others.iter().map(held_line));
            }
        }
        None => {
            lines.push(format!(
                "Base branch: {} (the project's baseBranch); the remote has no {} branch yet, so this run's landing creates it",
                f.base, f.base
            ));
            if f.others.is_empty() {
                lines.push(
                    "Held by the other trees: there are no other trees in this checkout.".into(),
                );
            } else {
                lines.push(
                    "Held by the other trees, read now without a base — committed is every file in the tree's HEAD commits, and uncommitted:"
                        .into(),
                );
                lines.extend(f.others.iter().map(held_line));
            }
        }
    }
    lines.push(format!("Method: {METHOD}"));
    lines.join("\n")
}

fn git(dir: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// The trees `git worktree list --porcelain` prints, bare entries left out.
pub fn parse_worktrees(porcelain: &str) -> Vec<Tree> {
    porcelain
        .split("\n\n")
        .filter_map(|block| {
            let field = |name: &str| {
                block
                    .lines()
                    .find_map(|l| l.strip_prefix(name)?.strip_prefix(' ').map(str::to_string))
            };
            let has = |name: &str| {
                block
                    .lines()
                    .any(|l| l == name || l.starts_with(&format!("{name} ")))
            };
            let path = field("worktree")?;
            if has("bare") {
                return None;
            }
            Some(Tree {
                path: PathBuf::from(path),
                head: field("HEAD"),
                branch: field("branch").map(|b| b.trim_start_matches("refs/heads/").to_string()),
                prunable: has("prunable"),
            })
        })
        .collect()
}

/// `-z` output split into its paths. `status --porcelain -z --no-renames` prefixes each with two
/// status letters and a space; `diff --name-only -z` prints the path alone.
fn nul_paths(text: &str, status: bool) -> Vec<String> {
    text.split('\0')
        .filter(|s| !s.is_empty())
        .map(|s| if status { s.get(3..).unwrap_or(s) } else { s }.to_string())
        .collect()
}

fn same_path(a: &Path, b: &Path) -> bool {
    let canon = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    canon(a) == canon(b)
}

/// Whether the remote holds `refs/heads/<base>`, asked of the remote itself. An unreadable remote
/// is a refusal and never an answer of no: only a remote that answered and named no such branch
/// lets the brief say it has none.
fn remote_has_branch(worktree: &Path, base: &str) -> Result<bool, String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(worktree)
        .env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "ls-remote",
            "--heads",
            "origin",
            &format!("refs/heads/{base}"),
        ])
        .output()
        .map_err(|e| format!("git could not run to read the remote `origin`: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "the remote `origin` cannot be read, so whether it has a {base} branch is unknown and the run is not briefed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(!String::from_utf8_lossy(&out.stdout).trim().is_empty())
}

/// The run's own tree and what every other tree of its checkout holds against `origin/<base>`, or
/// the refusal naming what could not be read.
pub fn read_trees(
    worktree: &Path,
    base: &str,
    keys_of: &dyn Fn(&Path) -> Vec<String>,
) -> Result<(Tree, Option<String>, Vec<Held>), String> {
    let listed = git(worktree, &["worktree", "list", "--porcelain"]).ok_or_else(|| {
        format!(
            "{} is not a git checkout this box can read — the run was declared over a tree that is gone or was never one",
            worktree.display()
        )
    })?;
    let trees = parse_worktrees(&listed);
    let target = trees
        .iter()
        .find(|t| same_path(&t.path, worktree))
        .cloned()
        .ok_or_else(|| {
            format!(
                "git lists no worktree at {} — `git worktree list` names the ones this checkout has",
                worktree.display()
            )
        })?;
    let base_ref = format!("origin/{base}");
    let local = git(
        worktree,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("{base_ref}^{{commit}}"),
        ],
    )
    .map(|s| s.trim().to_string())
    .filter(|s| !s.is_empty());
    let base_sha = match local {
        Some(sha) => Some(sha),
        None => match remote_has_branch(worktree, base)? {
            true => {
                return Err(format!(
                    "{base_ref} is not a ref in this checkout, and the project's base branch is {base} — `git fetch origin {base}` and brief again; the held trees are never read against another branch"
                ))
            }
            false => None,
        },
    };
    // With no base there is nothing landed: committed is everything the tree's HEAD holds.
    let range = match &base_sha {
        Some(_) => vec![format!("{base_ref}...HEAD")],
        None => {
            let empty = git(worktree, &["hash-object", "-t", "tree", "/dev/null"])
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "git could not name the empty tree, so the held trees cannot be read without a base".to_string())?;
            vec![empty, "HEAD".to_string()]
        }
    };
    let others = trees
        .into_iter()
        .filter(|t| !same_path(&t.path, &target.path))
        .map(|tree| {
            let readable = !tree.prunable && tree.path.is_dir();
            let committed = readable
                .then(|| {
                    let mut args = vec!["diff", "--name-only", "-z"];
                    args.extend(range.iter().map(String::as_str));
                    git(&tree.path, &args)
                })
                .flatten()
                .map(|t| nul_paths(&t, false));
            let uncommitted = readable
                .then(|| git(&tree.path, &["status", "--porcelain", "-z", "--no-renames"]))
                .flatten()
                .map(|t| nul_paths(&t, true));
            Held {
                keys: keys_of(&tree.path),
                tree: Tree {
                    prunable: tree.prunable || !tree.path.is_dir(),
                    ..tree
                },
                committed,
                uncommitted,
            }
        })
        .collect();
    Ok((target, base_sha, others))
}

fn text_field(v: &Value, field: &str, path: &str) -> Result<String, String> {
    v.get(field)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| format!("GET {path} carries no `{field}`"))
}

/// Why a project answers no `baseBranch`, and who may give it one. Core reads it from the project
/// document's `source.git.defaultBranch`, so only a git source carries one: a storefront project's
/// work lives on its provider and no branch holds it (hop, an Autoflow project, refused 2026-10-07
/// with a sentence that named neither the setting nor who writes it).
pub fn no_base_branch(project_id: &str, config: Option<&Value>) -> String {
    let lead = format!(
        "GET /api/projects/{project_id} carries no `baseBranch`, which `run brief` reads held trees against (origin/<baseBranch>, never origin/HEAD)"
    );
    let set_it = format!(
        "a holder of `project.admin` on the project declares it as `source.git.defaultBranch` in the project document: read `forge-runner api projects/{project_id}/config`, then send it back with `-X PUT` as {{ baseRevision, document }} (the web app's Configuration tab writes the same document)"
    );
    let source = config.and_then(|c| c.pointer("/document/source"));
    match source.and_then(|s| s.get("type")).and_then(Value::as_str) {
        Some("storefront") => {
            let named = source
                .and_then(|s| s.pointer("/storefront/provider"))
                .and_then(Value::as_str);
            let provider = named.unwrap_or("its provider");
            let binding = named.map_or_else(
                || "a binding to its provider".to_string(),
                |p| format!("{} {p} binding", runner_platform::english::indefinite_article(p)),
            );
            format!(
                "{lead}: the project's source is a storefront on {provider}, whose work lives on {provider} and in no branch, so it has no base branch to declare. Write this run's brief by hand; a git source cannot be declared beside {binding} (GITLESS_BINDING_ON_GIT_SOURCE)"
            )
        }
        Some("none") => format!(
            "{lead}: the project document declares no source (`source.type` \"none\"); {set_it}, with `source.type` \"git\" and the repository"
        ),
        Some(other) => format!("{lead}: the project document's source is `{other}`, which names no branch; {set_it}"),
        None if config.is_none() => format!(
            "{lead}, and its project document could not be read to say why; {set_it}"
        ),
        None => format!("{lead}: the project holds no project document; {set_it}"),
    }
}

/// What a declared run is briefed over: its tree, project, issue keys, requirements and paired project.
pub type Declared = (
    PathBuf,
    String,
    Vec<String>,
    Vec<String>,
    TreeOrigin,
    Option<String>,
);

/// The refusal for a run this box cannot brief, or the run with its project, issue keys and the
/// requirement a judge run judges.
pub fn declared(led: &Ledger, run_id: &str) -> anyhow::Result<Declared> {
    let Some(run) = led.run(run_id)? else {
        anyhow::bail!(
            "no run {run_id} on this box — a brief is for a run `forge-runner run declare` answered; declare the run first, then brief the id it prints"
        );
    };
    if let Some(by) = &run.ended_by {
        anyhow::bail!(
            "run {run_id} has ended (by {by}: {}) — a brief is for a run about to be dispatched; declare a new one",
            run.ended_reason.as_deref().unwrap_or("no reason recorded")
        );
    }
    let Some(project_id) = run.project_id.clone() else {
        anyhow::bail!("run {run_id} records no project, so there is no base branch to read for it");
    };
    let keys = led
        .issues(run_id)?
        .into_iter()
        .map(|m| m.issue_key)
        .collect();
    Ok((
        run.worktree_path,
        project_id,
        keys,
        run.requirements,
        run.worktree_origin,
        run.tree_project,
    ))
}

pub fn paired_base(worktree: &Path, paired: &str) -> Result<String, String> {
    git(
        worktree,
        &[
            "symbolic-ref",
            "--quiet",
            "--short",
            "refs/remotes/origin/HEAD",
        ],
    )
    .as_deref()
    .and_then(|head| head.trim().strip_prefix("origin/"))
    .filter(|b| !b.is_empty())
    .map(str::to_string)
    .ok_or_else(|| {
        format!(
            "{} is a tree of paired project {paired}'s repository, whose `origin` names no default \
             branch (`refs/remotes/origin/HEAD`), so there is no branch to read the run's work \
             against. Run `git remote set-head origin --auto` in that checkout and brief again",
            worktree.display()
        )
    })
}

pub async fn brief(client: &CoreClient, run_id: &str) -> anyhow::Result<String> {
    let led = Ledger::open_read_only(&Ledger::default_path()?)?;
    let run_id = &super::full_id(&led, run_id)?;
    let (worktree, project_id, keys, requirements, tree_origin, paired) = declared(&led, run_id)?;
    let request = led.run(run_id)?.and_then(|r| r.request);

    let project_path = format!("/api/projects/{project_id}");
    let project = get_json(client, &project_path)
        .await
        .map_err(anyhow::Error::msg)?;
    let base = match (&paired, text_field(&project, "baseBranch", &project_path)) {
        (Some(paired), _) => paired_base(&worktree, paired).map_err(anyhow::Error::msg)?,
        (None, Ok(base)) => base,
        (None, Err(_)) => {
            let config = get_json(client, &format!("/api/projects/{project_id}/config")).await;
            anyhow::bail!("{}", no_base_branch(&project_id, config.as_ref().ok()));
        }
    };
    let project_slug = text_field(&project, "slug", &project_path).map_err(anyhow::Error::msg)?;

    let mut issues = Vec::new();
    for key in keys {
        let path = format!("/api/issues/{key}?projectId={project_id}");
        let issue = get_json(client, &path).await.map_err(anyhow::Error::msg)?;
        issues.push((
            key,
            text_field(&issue, "id", &path).map_err(anyhow::Error::msg)?,
        ));
    }

    let open_runs = led.unclosed_runs()?;
    let keys_of = |path: &Path| -> Vec<String> {
        open_runs
            .iter()
            .filter(|r| r.ended_by.is_none() && same_path(&r.worktree_path, path))
            .flat_map(|r| led.issues(&r.run_id).unwrap_or_default())
            .map(|m| m.issue_key)
            .collect()
    };
    let (tree, base_sha, others) =
        read_trees(&worktree, &base, &keys_of).map_err(anyhow::Error::msg)?;

    Ok(compose(&Facts {
        run_id: run_id.to_string(),
        issues,
        requirements,
        request,
        project_slug,
        project_id,
        base,
        base_sha,
        tree,
        tree_origin,
        others,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree(path: &str, branch: Option<&str>) -> Tree {
        Tree {
            path: path.into(),
            head: Some("1aae01978374e30b3c35f799789b4441a9798a78".into()),
            branch: branch.map(str::to_string),
            prunable: false,
        }
    }

    #[test]
    fn porcelain_names_each_tree_its_branch_and_whether_it_is_gone() {
        let listed = "worktree /r\nHEAD aaa\nbranch refs/heads/dev\n\n\
                      worktree /r/.claude/worktrees/ISS-1\nHEAD bbb\nbranch refs/heads/dev-ISS-1\n\n\
                      worktree /r/.claude/worktrees/ISS-2\nHEAD ccc\ndetached\nprunable gitdir file points to non-existent location\n\n\
                      worktree /bare.git\nbare\n";
        let trees = parse_worktrees(listed);
        assert_eq!(trees.len(), 3, "{trees:?}");
        assert_eq!(trees[0].branch.as_deref(), Some("dev"));
        assert_eq!(trees[1].branch.as_deref(), Some("dev-ISS-1"));
        assert_eq!(
            (trees[2].branch.as_deref(), trees[2].prunable),
            (None, true)
        );
    }

    #[test]
    fn the_brief_says_every_fact_and_the_method() {
        let text = compose(&Facts {
            run_id: "70d69d6e".into(),
            issues: vec![("ISS-294".into(), "6d86898e".into())],
            requirements: Vec::new(),
            request: None,
            project_slug: "forge".into(),
            project_id: "d1bb4907".into(),
            base: "dev".into(),
            base_sha: Some("1aae01978374e30b3c35f799789b4441a9798a78".into()),
            tree: tree("/r/.claude/worktrees/ISS-294", Some("dev-ISS-294")),
            tree_origin: TreeOrigin::Adopted,
            others: vec![
                Held {
                    tree: tree("/r", Some("dev")),
                    keys: vec![],
                    committed: Some(vec![]),
                    uncommitted: Some(vec![]),
                },
                Held {
                    tree: tree("/r/.claude/worktrees/ISS-280", Some("dev-ISS-280")),
                    keys: vec!["ISS-280".into()],
                    committed: Some(vec!["a.rs".into(), "b.rs".into()]),
                    uncommitted: None,
                },
                Held {
                    tree: tree("/r/.claude/worktrees/ISS-261", None),
                    keys: vec!["ISS-261".into(), "ISS-262".into()],
                    committed: Some(vec![]),
                    uncommitted: Some(vec![]),
                },
            ],
        });
        for want in [
            "ISS-294 · issue 6d86898e",
            "Project: forge · d1bb4907",
            "Run: 70d69d6e",
            "\nFORGE_RUN=70d69d6e\n",
            "Tree: /r/.claude/worktrees/ISS-294 · branch dev-ISS-294 · head 1aae01978",
            "Tree origin: adopted — it stood before this run was declared over it",
            "Base branch: dev (the project's baseBranch); held trees read against origin/dev at 1aae01978",
            "  /r (branch dev): nothing held",
            "  /r/.claude/worktrees/ISS-280 (issue ISS-280 · branch dev-ISS-280): committed: a.rs, b.rs; uncommitted: not read",
            "  /r/.claude/worktrees/ISS-261 (issues ISS-261, ISS-262 · detached HEAD): nothing held",
            "Method: forge-runner api guides/issue-flow.md",
        ] {
            assert!(text.contains(want), "missing `{want}` in:\n{text}");
        }
    }

    #[test]
    fn a_missing_base_branch_names_the_setting_and_who_writes_it() {
        let none = no_base_branch(
            "p1",
            Some(&serde_json::json!({ "document": { "source": { "type": "none" } } })),
        );
        for want in [
            "carries no `baseBranch`",
            "`project.admin`",
            "`source.git.defaultBranch`",
            "forge-runner api projects/p1/config",
            "-X PUT",
        ] {
            assert!(none.contains(want), "missing `{want}` in: {none}");
        }
        let undocumented = no_base_branch("p1", Some(&serde_json::json!({ "document": null })));
        assert!(
            undocumented.contains("holds no project document"),
            "{undocumented}"
        );
        let unread = no_base_branch("p1", None);
        assert!(unread.contains("could not be read"), "{unread}");
    }

    #[test]
    fn a_storefront_project_is_told_it_has_no_branch_to_declare() {
        let text = no_base_branch(
            "p1",
            Some(&serde_json::json!({ "document": { "source": {
                "type": "storefront",
                "storefront": { "provider": "autoflow", "binding": "b" }
            } } })),
        );
        assert!(text.contains("storefront on autoflow"), "{text}");
        assert!(text.contains("no base branch to declare"), "{text}");
        assert!(text.contains("GITLESS_BINDING_ON_GIT_SOURCE"), "{text}");
        assert!(
            !text.contains("-X PUT"),
            "a storefront has no branch to write: {text}"
        );
    }

    /// A scratch repository whose base branch (`dev`) is ahead of the remote's default (`main`), with
    /// one more tree holding a committed and an uncommitted file.
    fn scratch_repo() -> PathBuf {
        let id = uuid::Uuid::new_v4();
        let root = std::env::temp_dir().join(format!("forge-brief-{id}"));
        let repo = root.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let run = |dir: &Path, args: &[&str]| {
            let out = Command::new("git")
                .arg("-C")
                .arg(dir)
                .args([
                    "-c",
                    "user.email=t@t",
                    "-c",
                    "user.name=t",
                    "-c",
                    "commit.gpgsign=false",
                ])
                .args(args)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "git {args:?}: {}",
                String::from_utf8_lossy(&out.stderr)
            );
        };
        run(&repo, &["init", "-q", "-b", "dev"]);
        std::fs::write(repo.join("base.txt"), "base").unwrap();
        run(&repo, &["add", "."]);
        run(&repo, &["commit", "-qm", "base"]);
        // origin/main is the remote's default and lags dev by one landed commit, the shape this
        // checkout has: a reading against it names `landed.txt` as held by every tree.
        run(&repo, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
        run(
            &repo,
            &[
                "symbolic-ref",
                "refs/remotes/origin/HEAD",
                "refs/remotes/origin/main",
            ],
        );
        std::fs::write(repo.join("landed.txt"), "l").unwrap();
        run(&repo, &["add", "."]);
        run(&repo, &["commit", "-qm", "landed"]);
        run(&repo, &["update-ref", "refs/remotes/origin/dev", "HEAD"]);
        let one = root.join("one");
        let two = root.join("two");
        run(
            &repo,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "dev-one",
                one.to_str().unwrap(),
                "dev",
            ],
        );
        run(
            &repo,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "dev-two",
                two.to_str().unwrap(),
                "dev",
            ],
        );
        std::fs::write(two.join("committed.rs"), "c").unwrap();
        run(&two, &["add", "."]);
        run(&two, &["commit", "-qm", "work"]);
        std::fs::write(two.join("open file.rs"), "u").unwrap();
        root
    }

    #[test]
    fn other_trees_are_read_against_the_projects_base_and_never_origin_head() {
        let root = scratch_repo();
        let none = |_: &Path| Vec::new();
        let (target, base_sha, others) = read_trees(&root.join("one"), "dev", &none).unwrap();
        assert_eq!(target.branch.as_deref(), Some("dev-one"));
        assert_eq!(base_sha.map(|s| s.len()), Some(40));
        let two = others
            .iter()
            .find(|h| h.tree.branch.as_deref() == Some("dev-two"))
            .expect("the other tree is listed");
        assert_eq!(two.committed, Some(vec!["committed.rs".to_string()]));
        assert_eq!(two.uncommitted, Some(vec!["open file.rs".to_string()]));
        let main = others
            .iter()
            .find(|h| h.tree.branch.as_deref() == Some("dev"))
            .expect("the checkout's own tree is listed");
        assert_eq!(main.committed, Some(vec![]), "{main:?}");
        assert!(others
            .iter()
            .all(|h| h.tree.branch.as_deref() != Some("dev-one")));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_paired_tree_is_read_against_its_own_repositorys_default_branch() {
        let root = scratch_repo();
        let tree = root.join("one");
        assert_eq!(paired_base(&tree, "proj-plugin"), Ok("main".to_string()));
        git_in(
            &root.join("repo"),
            &["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"],
        );
        let why = paired_base(&tree, "proj-plugin").unwrap_err();
        assert!(why.contains("proj-plugin"), "{why}");
        assert!(why.contains("git remote set-head origin --auto"), "{why}");
        let _ = std::fs::remove_dir_all(&root);
    }

    fn git_in(dir: &Path, args: &[&str]) {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args([
                "-c",
                "user.email=t@t",
                "-c",
                "user.name=t",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    fn bare_remote(root: &Path) -> PathBuf {
        let remote = root.join("remote.git");
        std::fs::create_dir_all(&remote).unwrap();
        git_in(&remote, &["init", "-q", "--bare"]);
        remote
    }

    #[test]
    fn a_base_the_remote_has_but_this_checkout_never_fetched_is_refused_by_name() {
        let root = scratch_repo();
        let remote = bare_remote(&root);
        let repo = root.join("repo");
        git_in(
            &repo,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        );
        git_in(&repo, &["push", "-q", "origin", "dev:release"]);
        // the push recorded origin/release; drop it, so this checkout never fetched the branch.
        git_in(&repo, &["update-ref", "-d", "refs/remotes/origin/release"]);
        let none = |_: &Path| Vec::new();
        let why = read_trees(&root.join("one"), "release", &none).unwrap_err();
        assert!(why.contains("origin/release is not a ref"), "{why}");
        assert!(why.contains("git fetch origin release"), "{why}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_remote_with_no_base_branch_is_briefed_and_says_so() {
        let root = scratch_repo();
        let remote = bare_remote(&root);
        let repo = root.join("repo");
        git_in(
            &repo,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        );
        let none = |_: &Path| Vec::new();
        let (_, base_sha, others) = read_trees(&root.join("one"), "release", &none).unwrap();
        assert_eq!(base_sha, None);
        let two = others
            .iter()
            .find(|h| h.tree.branch.as_deref() == Some("dev-two"))
            .expect("the other tree is listed");
        let committed = two.committed.clone().expect("committed is read");
        for f in ["base.txt", "landed.txt", "committed.rs"] {
            assert!(committed.contains(&f.to_string()), "{committed:?}");
        }
        assert_eq!(two.uncommitted, Some(vec!["open file.rs".to_string()]));
        let text = compose(&Facts {
            run_id: "r".into(),
            issues: vec![],
            requirements: Vec::new(),
            request: None,
            project_slug: "p".into(),
            project_id: "i".into(),
            base: "release".into(),
            base_sha,
            tree: tree("/r/one", Some("dev-one")),
            tree_origin: TreeOrigin::Created,
            others,
        });
        assert!(
            text.contains("the remote has no release branch yet, so this run's landing creates it"),
            "{text}"
        );
        assert!(
            text.contains("without a base — committed is every file"),
            "{text}"
        );
        assert!(!text.contains("read against origin/release"), "{text}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_remote_that_cannot_be_read_is_refused_never_taken_for_empty() {
        let root = scratch_repo();
        let repo = root.join("repo");
        let gone = root.join("no-such-remote.git");
        git_in(&repo, &["remote", "add", "origin", gone.to_str().unwrap()]);
        let none = |_: &Path| Vec::new();
        let why = read_trees(&root.join("one"), "release", &none).unwrap_err();
        assert!(why.contains("the remote `origin` cannot be read"), "{why}");
        assert!(why.contains("not briefed"), "{why}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_run_this_box_never_declared_or_already_ended_is_refused_naming_it() {
        let dir = std::env::temp_dir().join(format!("forge-brief-ledger-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut led = Ledger::open(&dir.join("ledger.sqlite")).unwrap();
        let why = declared(&led, "no-such-run").unwrap_err().to_string();
        assert!(why.contains("no run no-such-run on this box"), "{why}");

        let run = led
            .create_run_group(runner_core::ledger::NewRun {
                run_id: "run-1".into(),
                project_id: "p-1".into(),
                master_session_id: "m".into(),
                worktree_path: "/r/one".into(),
                boot_id: "b".into(),
                issue_keys: vec!["ISS-9".into()],
                role: None,
                requirements: Vec::new(),
                request: None,
                name: None,
                worktree_origin: runner_core::ledger::TreeOrigin::Created,
                worktree_base: None,
                tree_project: None,
            })
            .unwrap();
        let (path, project, keys, ..) = declared(&led, &run.run_id).unwrap();
        assert_eq!(
            (path, project.as_str(), keys),
            ("/r/one".into(), "p-1", vec!["ISS-9".to_string()])
        );

        led.end_run("run-1", "master", "landed").unwrap();
        let why = declared(&led, "run-1").unwrap_err().to_string();
        assert!(
            why.contains("run run-1 has ended (by master: landed)"),
            "{why}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
