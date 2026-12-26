//! The forge-master skill a bound checkout carries, and the record of every
//! write of it.
//!
//! The skill used to be written only where a pane was placed, so it followed
//! "a pane was placed here since the last build" rather than "this project is
//! bound to a box running this build": an adopted pane kept the copy it was
//! placed with, and a bound project with no master had none (ISS-1357). It is
//! now written at bind, at provision and at every daemon start, and placement
//! goes through the same rule.
//!
//! The file lands under `.claude/`, which is only harmless where the
//! checkout's git ignores it. Where it does not, `.claude/` is first added to
//! the checkout's box-local exclude file ([`git_exclude`]); where that cannot
//! be done, or the file is tracked, the write is refused and recorded rather
//! than made.
//!
//! `forge-runner status` is another process, so every outcome goes into
//! [`RECORD`] in the runner's config directory, which it reads back.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::git_exclude::{self, Refused};

pub const ASSET: &str = include_str!("../assets/forge-master-skill.md");

/// Where the skill lives inside a checkout, as git names it.
pub const RELATIVE: &str = ".claude/skills/forge-master/SKILL.md";

/// The skill's file in `repo`, joined component by component so the path
/// printed carries one separator, the platform's own.
pub fn path_in(repo: &Path) -> PathBuf {
    RELATIVE
        .split('/')
        .fold(repo.to_path_buf(), |p, c| p.join(c))
}

pub const RECORD: &str = "master-skill.json";

/// The record's shape. A reader refuses any other by name rather than read a
/// newer build's record as this one's.
pub const RECORD_VERSION: u32 = 1;

/// What one install did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Outcome {
    /// The file was absent or held other bytes, and now holds the asset.
    Written,
    /// The file already held the asset, and was left untouched.
    Current,
    /// The checkout's git still does not ignore the path with `.claude/` in
    /// `exclude`, so a rule of its own un-ignores it.
    NotIgnored { exclude: PathBuf },
    /// The checkout's git tracks the path, which no ignore rule undoes.
    Tracked,
    /// The checkout could not be written, or whether it may be could not be read.
    Failed { detail: String },
    /// The project is assigned to this box and names a checkout on neither side.
    NoCheckout,
}

impl Outcome {
    pub fn installed(&self) -> bool {
        matches!(self, Outcome::Written | Outcome::Current)
    }

    /// What this outcome says about `path`, in the words `status` and the
    /// journal both print.
    pub fn says(&self, path: Option<&Path>, build: &str) -> String {
        let shown = path
            .map(|p| path_in(p).display().to_string())
            .unwrap_or_else(|| "no checkout".into());
        match self {
            Outcome::Written => format!("written by {build} ← {shown}"),
            Outcome::Current => {
                format!("already the asset of {build}, which checked it and left it untouched ← {shown}")
            }
            Outcome::NotIgnored { exclude } => format!(
                "NOT WRITTEN — {} holds `.claude/` and that checkout's git still does not ignore {RELATIVE}, so a rule of its own (a `!` pattern in a .gitignore) un-ignores it and writing it would leave untracked work there; remove that rule and the next daemon start writes it (checked by {build}) ← {shown}",
                exclude.display()
            ),
            Outcome::Tracked => format!(
                "NOT WRITTEN — that checkout's git tracks {RELATIVE}, so writing it would change a committed file; an ignore rule does not undo that, so it is written only once somebody takes it out of the index on purpose (`git rm --cached`), and the next daemon start then ignores and writes it (checked by {build}) ← {shown}"
            ),
            Outcome::Failed { detail } => {
                format!("NOT WRITTEN — {detail} (checked by {build}) ← {shown}")
            }
            Outcome::NoCheckout => format!(
                "NOT WRITTEN — assigned to this box and names a checkout on neither side, so there is nowhere to write it; `forge-runner bind <slug> --path <dir>` (checked by {build})"
            ),
        }
    }
}

/// Which write point an outcome came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Point {
    Start,
    Bind,
    Provision,
    Placement,
}

impl Point {
    pub fn word(self) -> &'static str {
        match self {
            Point::Start => "at daemon start",
            Point::Bind => "at bind",
            Point::Provision => "at provision",
            Point::Placement => "at pane placement",
        }
    }
}

/// Write the asset into `repo`, or say why not. Never writes outside
/// `<repo>/.claude/skills/forge-master/` but for the one exclude line
/// [`git_exclude::ensure_ignored`] adds.
pub fn install(repo: &Path) -> Outcome {
    match std::fs::metadata(repo) {
        Ok(m) if m.is_dir() => {}
        Ok(_) => {
            return failed(format!("{} is not a directory", repo.display()));
        }
        Err(e) => return failed(format!("the checkout {}: {e}", repo.display())),
    }
    // Asked of the directory: the write stages a temporary sibling there first.
    match git_exclude::ensure_ignored_as(repo, RELATIVE, ".claude/skills/forge-master/") {
        Ok(_) => {}
        Err(Refused::Tracked) => return Outcome::Tracked,
        Err(Refused::StillNotIgnored { exclude, .. }) => return Outcome::NotIgnored { exclude },
        Err(refused @ (Refused::Exclude { .. } | Refused::Git(_))) => {
            return failed(refused.to_string())
        }
    }
    let path = path_in(repo);
    match std::fs::read(&path) {
        Ok(bytes) if bytes == ASSET.as_bytes() => return Outcome::Current,
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return failed(format!("{}: {e}", path.display())),
    }
    match write_replacing(&path, ASSET.as_bytes()) {
        Ok(()) => Outcome::Written,
        Err(e) => failed(format!("{}: {e}", path.display())),
    }
}

fn failed(detail: String) -> Outcome {
    Outcome::Failed { detail }
}

/// Through a sibling and a rename, so a session reading the skill while it is
/// replaced reads one whole copy or the other.
fn write_replacing(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = path.parent().expect("RELATIVE has a parent");
    std::fs::create_dir_all(dir)?;
    static ATTEMPT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = ATTEMPT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = dir.join(format!(".SKILL.md.{}.{n}.tmp", std::process::id()));
    let written = std::fs::write(&tmp, bytes).and_then(|()| std::fs::rename(&tmp, path));
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub slug: String,
    pub path: Option<PathBuf>,
    pub at_ms: i64,
    pub point: Point,
    /// The build that made this install, `<version> (<commit>)`.
    pub build: String,
    pub outcome: Outcome,
}

impl Entry {
    pub fn now(slug: &str, path: Option<&Path>, point: Point, outcome: Outcome) -> Self {
        Self {
            slug: slug.to_string(),
            path: path.map(Path::to_path_buf),
            at_ms: runner_core::agent_activity::now_ms(),
            point,
            build: format!(
                "{} ({})",
                runner_update::CURRENT_VERSION,
                runner_update::BUILD_COMMIT
            ),
            outcome,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub version: u32,
    /// One per project and checkout: a project whose server and local
    /// bindings name two checkouts has a line for each, and one naming none
    /// has a line of its own.
    pub entries: Vec<Entry>,
}

pub type Read = crate::record_file::Read<Record>;

pub fn record_path(dir: &Path) -> PathBuf {
    dir.join(RECORD)
}

pub fn read(dir: &Path) -> Read {
    crate::record_file::read(&record_path(dir), RECORD_VERSION)
}

/// How a write merges into what the record already holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Merge {
    /// The start sweep's whole census, begun at `since_ms`: a line it does not
    /// cover is a project no longer bound and goes, unless it was recorded
    /// after the census began — a `bind` the census could not have seen.
    Census { since_ms: i64 },
    /// One write point, one checkout: every other line stands.
    Upsert,
}

fn same_checkout(a: &Entry, b: &Entry) -> bool {
    a.slug == b.slug && a.path == b.path
}

fn merged(held: Vec<Entry>, new: Vec<Entry>, merge: Merge) -> Vec<Entry> {
    let covered = |e: &Entry| {
        new.iter().any(|n| {
            same_checkout(n, e)
                // A project now recorded with a checkout no longer has none.
                || (e.slug == n.slug && e.path.is_none() && n.path.is_some())
        })
    };
    let mut out: Vec<Entry> = held
        .into_iter()
        .filter(|e| !covered(e))
        .filter(|e| match merge {
            Merge::Census { since_ms } => e.at_ms >= since_ms,
            Merge::Upsert => true,
        })
        .collect();
    out.extend(new);
    out.sort_by(|a, b| (&a.slug, &a.path).cmp(&(&b.slug, &b.path)));
    out
}

/// Merge `entries` into the record under an exclusive lock, so a `bind` and
/// the daemon writing at once cannot drop each other's line.
pub fn record(dir: &Path, entries: Vec<Entry>, merge: Merge) -> Result<(), String> {
    crate::record_file::rewrite(dir, RECORD, RECORD_VERSION, |held: Option<Record>| Record {
        version: RECORD_VERSION,
        entries: merged(held.map(|r| r.entries).unwrap_or_default(), entries, merge),
    })
}

/// Install into one checkout, record the outcome where `dir` names a record,
/// and log it. What bind, provision and placement each call.
pub fn install_and_record(slug: &str, repo: &Path, point: Point, dir: Option<&Path>) -> Outcome {
    let outcome = install(repo);
    let entry = Entry::now(slug, Some(repo), point, outcome.clone());
    log(&entry);
    save(dir, vec![entry], Merge::Upsert);
    outcome
}

/// Install into every checkout this box is bound to, once per checkout, and
/// record a line for each project at each, and each assignment naming no
/// checkout. `census_from` is when the set was read, and is `None` where it is
/// not the whole census: one read without the server's assignments prunes
/// nothing, since the lines it would drop are the projects it could not see.
pub fn install_every(
    checkouts: &[(String, PathBuf)],
    pathless: &[String],
    census_from: Option<i64>,
    dir: Option<&Path>,
) -> Vec<Entry> {
    let mut done: Vec<(&Path, Outcome)> = Vec::new();
    let mut entries: Vec<Entry> = Vec::new();
    for (slug, repo) in checkouts {
        let outcome = match done.iter().find(|(p, _)| p == repo) {
            Some((_, o)) => o.clone(),
            None => {
                let o = install(repo);
                done.push((repo, o.clone()));
                o
            }
        };
        let entry = Entry::now(slug, Some(repo), Point::Start, outcome);
        log(&entry);
        entries.push(entry);
    }
    for slug in pathless {
        if entries.iter().any(|e| &e.slug == slug) {
            continue;
        }
        let entry = Entry::now(slug, None, Point::Start, Outcome::NoCheckout);
        log(&entry);
        entries.push(entry);
    }
    let merge = match census_from {
        Some(since_ms) => Merge::Census { since_ms },
        None => Merge::Upsert,
    };
    save(dir, entries.clone(), merge);
    entries
}

fn save(dir: Option<&Path>, entries: Vec<Entry>, merge: Merge) {
    let Some(dir) = dir else {
        tracing::warn!(
            "[skill] no config directory resolves on this box, so `forge-runner status` cannot be told what the forge-master install did"
        );
        return;
    };
    if let Err(e) = record(dir, entries, merge) {
        tracing::warn!(
            "[skill] the install record could not be written, so `forge-runner status` reports an older one: {e}"
        );
    }
}

fn log(entry: &Entry) {
    let slug = &entry.slug;
    let said = entry.outcome.says(entry.path.as_deref(), &entry.build);
    let when = entry.point.word();
    match &entry.outcome {
        Outcome::Written => tracing::info!("[skill] {slug} {when}: {said}"),
        Outcome::Current => tracing::debug!("[skill] {slug} {when}: {said}"),
        _ => tracing::warn!("[skill] {slug} {when}: {said}"),
    }
}

#[cfg(test)]
mod tests {
    use super::ASSET;

    /// The plugin's `forge` CLI is built against one core and a box can be bound to another, so a
    /// master sent there for a method or a write meets a verb its core refuses (ISS-275). Every
    /// command the skill names is `forge-runner`'s, whose `api` reaches the core this box talks to.
    #[test]
    fn the_skill_names_no_command_of_the_plugin_cli() {
        let named: Vec<&str> = ASSET
            .match_indices("`forge ")
            .map(|(at, _)| ASSET[at..].lines().next().unwrap_or_default())
            .collect();
        assert!(
            named.is_empty(),
            "forge-master-skill.md names a command of the plugin's `forge` CLI, which a box's core may not serve: {named:?}"
        );
    }

    /// A release reads what each landing changed from its mark; a master marking outside git without
    /// `artifacts` leaves every row unclassified, so the skill names the list and its surfaces.
    #[test]
    fn the_skill_asks_no_pass_ritual() {
        let prose = ASSET.split_whitespace().collect::<Vec<_>>().join(" ");
        for gone in [
            "## The pass contract",
            "classify the posture",
            "what you passed over, and why",
            "A pass-over is written on the issue",
            "a row you do not build still gets a decision on the record",
            "deciding, on the record, about every row",
            "leave no row resting without a decision on it",
            "you owe it a reason",
            "still reports a posture",
        ] {
            assert!(
                !prose.contains(gone),
                "forge-master-skill.md again says {gone:?}, a report ritual the owner cut (ISS-861)"
            );
        }
        for kept in ["## A pass", "leave no row resting with nobody acting on it"] {
            assert!(
                prose.contains(kept),
                "forge-master-skill.md no longer says {kept:?}, so the goal or a kernel limit went with the ritual"
            );
        }
    }

    /// Owner, 2026-11-05 (ISS-984): masters filed their own findings straight into Delivery, a feature
    /// among them, because nothing drew the product lane apart from the technical one. Owner,
    /// 2026-11-07 (ISS-1057): a standalone technical defect is debt for Audit, an issue of its own
    /// only for priority, handoff or tracking, and only what the fix needs is fixed inside it.
    #[test]
    fn the_skill_places_the_master_in_the_loop_and_asks_no_routine_approval() {
        let prose = ASSET.split_whitespace().collect::<Vec<_>>().join(" ");
        for word in [
            "Product → Delivery → Release → Audit → Product",
            "Delivery conforms to it",
            "Audit is its own cleanup-window job, never a step of a pass",
            "what it finds returns to Product",
            "**You decide and execute, on the record; people set policy.**",
            "a new expectation no requirement holds yet",
            "A routine approval you ask for is a stall you made.",
            // ISS-1057 round 2: the aim and measure; under strict too, only a serious decision
            "**The aim is a whole outcome in use with the least waiting**",
            "delivery speed and release stability",
            "A person is asked only what no policy hands you",
            "only where the project's policy turns release approval on",
            "**Authority widens by results:**",
        ] {
            assert!(
                prose.contains(word),
                "forge-master-skill.md no longer says {word:?}, so a master reads delivery as the end of the loop or parks routine work on a person"
            );
        }
        for gone in [
            "asks for human control",
            "a ruling, an approval, an answer",
            "Where the route is a person's call",
            "backlog a person holding `issues.admit` put there",
            "a change rated high waits for its green cleanup",
            "and for an act the kernel still asks of one, such as a strict project's approval",
            "has made a person's approval at those gates its policy",
        ] {
            assert!(
                !prose.contains(gone),
                "forge-master-skill.md again says {gone:?}, which makes a routine approval a person's safeguard"
            );
        }
    }

    /// ISS-2094 (owner, 2026-12-23): the screens show each run by the name its master gave it, so the
    /// skill asks for one on every declaration.
    #[test]
    fn the_skill_asks_a_plain_words_name_of_every_run_declared() {
        assert!(
            ASSET.contains("**Name every run you declare** (`--name`): plain words, no issue keys."),
            "forge-master-skill.md no longer asks a name of every run declared, so the runs read as issue titles"
        );
        // ISS-2182 c1 (ISS-2285 c6): a box whose runner predates the flag refuses it
        assert!(
            ASSET.contains("An old runner refuses\n   it: omit it."),
            "forge-master-skill.md teaches --name with no line for a runner that refuses it"
        );
    }

    // a batch built while its issues read `open` shows them stuck on a dispatch that already happened
    /// ISS-1251: the skill is a map. What a master does in each situation, the doors' cards and the
    /// method are rendered by the core the box talks to (core's `guides/master-guide.test.ts` pins what
    /// it serves), so a teaching change needs no runner release and no box teaches an older method.
    #[test]
    fn the_skill_reads_its_methods_from_the_core_it_talks_to() {
        for door in [
            "`forge-runner api guides`",
            "`dispatch`",
            "`forge-master`",
            "`issue-flow`",
            "`forge-runner api <path>`",
            "`forge-runner api 'guides/doors.md?audience=master'`",
            "`forge-runner api 'guides/doors.md?door=<the door>'`",
        ] {
            assert!(
                ASSET.contains(door),
                "forge-master-skill.md no longer names {door}, so a master has no route to its method or its tracker that its own core serves"
            );
        }
        for method in [
            "## Direct mode",
            "## What is yours and nowhere else",
            "## Declare a run before you dispatch it",
        ] {
            assert!(
                !ASSET.contains(method),
                "forge-master-skill.md holds {method:?} again, a method the core serves, which a runner release would freeze on every box"
            );
        }
        assert!(
            ASSET.len() < 10_000,
            "forge-master-skill.md is {} bytes: the skill is a map, its method served by core",
            ASSET.len()
        );
    }
}
