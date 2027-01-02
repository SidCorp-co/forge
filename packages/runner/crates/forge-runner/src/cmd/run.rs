//! `run` — what a master calls to declare the work it is about to hand out.
//!
//! This is not a claim and not a dispatcher. `run declare` writes a row in this
//! box's own registry saying which issues the master is about to give a
//! subagent, and answers that row's id; the master then dispatches the subagent
//! exactly as it does today, inside its own session. `run close` says the row is
//! finished, including when the subagent it was declared for never started.
//!
//! Unlike `hook`, this verb DOES fail loudly. A hook must never break the agent
//! that runs it, so it swallows everything; a declaration that was refused and
//! reported success would let the master dispatch believing its work is
//! recorded when nothing is, which is the exact silence this issue exists to end.

mod brief;
mod owner;

use clap::{Args as ClapArgs, Subcommand};
use runner_core::judge_dir;
use runner_core::ledger::{Ledger, Named, SHORT_ID_CHARS};
use runner_daemon::{control, session_tokens};
use runner_platform::config::Config;

#[derive(ClapArgs)]
pub struct Args {
    #[command(subcommand)]
    pub cmd: Command,
}

#[derive(Subcommand)]
pub enum Command {
    Declare(DeclareArgs),
    Choice(ChoiceArgs),
    /// Say a declared run is finished, or never started.
    Close(CloseArgs),
    #[command(
        about = "Resume a run whose core session failed while the run is still live on this box: core opens it a session again, the issue's lease returns to it and the issue to in_progress, and its tree with its uncommitted work is kept"
    )]
    Resume(ResumeArgs),
    /// Have the next sweep try again to release a run whose release this box
    /// gave up on.
    Release(ReleaseArgs),
    /// Print the brief to dispatch a declared run with: its issues, project,
    /// base branch, tree, what the other trees hold, and the method it reads.
    Brief(BriefArgs),
    /// Ask whether a running builder already owns a scope, before dispatching a new one, and
    /// whether it keeps the scope or hands it over: a read of this box's ledger.
    Owner(OwnerArgs),
}

#[derive(ClapArgs)]
pub struct BriefArgs {
    /// The run id `run declare` answered.
    pub run_id: String,
}

#[derive(ClapArgs)]
pub struct DeclareArgs {
    /// The project this run is for. Refused unless this pane is its master.
    #[arg(long)]
    pub project: String,
    /// The issues the subagent is being given, repeated or comma-separated; else `--requirement`.
    #[arg(long, value_delimiter = ',')]
    pub issue: Vec<String>,
    /// The requirements the run works in place of any issue, repeated or comma-separated: their
    /// standing acts (trace, retie, judge) and their product debt with no issue filed: a draft checked
    /// against the code and brought to an accepted revision, issues, feedback and designs linked
    /// (Product debt, `forge-runner api guides/room-agent-record.md`). Takes `--role`, the role that
    /// does the work; only a `qa` or `reviewer` run judges them and reads testing secrets.
    #[arg(long, value_delimiter = ',', conflicts_with = "issue")]
    pub requirement: Vec<String>,
    #[arg(
        long,
        value_name = "ID",
        conflicts_with_all = ["issue", "requirement"],
        help = "The room request the run answers in place of any issue: the heard message's id as the owed read lists it, or its chat message id. For a deliverable that changes no code or config, such as a mockup or a research pack; code still goes through an issue. Takes `--name`, and its close says what was delivered (`run close --reason`)"
    )]
    pub request: Option<String>,
    /// What this run does, in a few plain words of the project's language ("Room chat goes through
    /// the receiver"), at most 80 characters: the name every screen shows it by. Never its issue
    /// keys, which it already carries: core refuses an empty name, a longer one and a list of keys.
    /// Without it the run reads by its issue's title.
    #[arg(long, value_name = "TEXT")]
    pub name: Option<String>,
    /// The worktree the subagent will work in: a tree of this project's repository, or of a paired
    /// project's, one this box is bound to with its checkout here (the other half of a two-repo
    /// change). A tree of any other repository is refused naming the bind that pairs it.
    #[arg(long)]
    pub worktree: String,
    /// Have the box cut the worktree for this run, on a new branch of this name: the path must not
    /// exist yet. A run declared without it adopts a tree that already stands, and no close,
    /// release or reaper ever removes an adopted tree; a tree cut for the run is removed when the
    /// run ends, unless it holds uncommitted files or commits whose change the branch it was cut
    /// from does not hold (that branch deleted since, origin's default branch, fetched first).
    #[arg(long, value_name = "BRANCH")]
    pub cut: Option<String>,
    /// The branch `--cut` starts from in the path's checkout, and the base its release reads work
    /// against. A branch is fetched and cut from `origin/<branch>`, refused where origin cannot give
    /// it; a sha, tag or full ref (`refs/heads/<local-branch>`) is taken as given; with none, the
    /// fetched `origin/HEAD`. Taken only with `--cut`: given alone, the declare is refused.
    #[arg(long, value_name = "REF", requires = "cut")]
    pub from: Option<String>,
    /// The role the subagent for this run is dispatched as (e.g. qa). A qa or reviewer run may be declared over closed issues to judge them; any other role is refused a closed issue.
    #[arg(long)]
    pub role: Option<String>,
    /// What the builder owns: a module, code area or standard. A builder lives while work in its
    /// scope keeps coming; `run owner --scope` names it before a new one is dispatched.
    #[arg(long)]
    pub scope: Option<String>,
    /// The builder (its agent id) the master resumes with this issue instead of dispatching a new
    /// subagent: a resume makes no Agent call, so the run is bound to it here. Refused while that
    /// agent still answers to an open run.
    #[arg(long, value_name = "AGENT_ID")]
    pub agent: Option<String>,
    #[arg(
        long,
        help = "Run every check the declaration meets (this pane's mastership, the issues, the tree, core's own check of the issues, and this box's ledger) and record nothing: no run, no cut tree. Prints what would be declared, or the refusal it would meet"
    )]
    pub dry_run: bool,
}

#[derive(ClapArgs)]
pub struct OwnerArgs {
    /// The scope to ask about: a module, code area or standard.
    #[arg(long)]
    pub scope: String,
    /// The project by short name or id; absent, the one this pane serves or stands in.
    #[arg(long)]
    pub project: Option<String>,
    /// The builder's context window in tokens, where it is not the default 200000 (a 1M model).
    #[arg(long, default_value_t = runner_core::scope_handover::DEFAULT_WINDOW)]
    pub window: u64,
}

#[derive(ClapArgs)]
pub struct ChoiceArgs {
    /// The run id this pane inherited, as the refusal names it.
    pub run_id: String,
    /// `continue`, `restart` or `leave`, and nothing else.
    pub choice: String,
    /// Why, in your own words. Required: the record is what the next reader has.
    #[arg(long)]
    pub reason: String,
}

#[derive(ClapArgs)]
pub struct CloseArgs {
    /// The run id `run declare` answered.
    pub run_id: String,
    /// Why it is over — kept on the row for whoever reads it next.
    #[arg(long)]
    pub reason: Option<String>,
    #[arg(
        long,
        help = "End a run a replaced master session declared although its builder is still writing, once a close without it named that builder"
    )]
    pub cut_off: bool,
}

#[derive(ClapArgs)]
pub struct ResumeArgs {
    #[arg(help = "The run id `run declare` answered")]
    pub run_id: String,
}

#[derive(ClapArgs)]
pub struct ReleaseArgs {
    /// The run id the refusal named.
    pub run_id: String,
}

/// The way back from a release this box decided it could not make.
///
/// A release refused for longer than the grace window is not retried: its
/// leases go back, its run ends, and its checkout stays where it is.
///
/// This verb does not release anything itself. The sweep is the one writer of a
/// release, and a second process removing the same checkout is the race the
/// ledger exists to stop. What it does is retract the decision, so the daemon
/// tries again once the operator has fixed what the refusal named — or, where
/// the checkout was recorded returned and the refusal only settled, clears it
/// with nothing left to try, which is what it then says.
fn release(run_id: &str) -> anyhow::Result<()> {
    let mut led = Ledger::open(&Ledger::default_path()?)?;
    let run_id = full_id(&led, run_id)?;
    println!("{}", retract(&mut led, &run_id)?);
    Ok(())
}

/// The whole id of the run `typed` names — itself, or the one run whose id it
/// begins — or the refusal saying why it names none. An id that names nothing
/// is handed on as typed, so each verb refuses it exactly as it always has.
pub(crate) fn full_id(led: &Ledger, typed: &str) -> anyhow::Result<String> {
    Ok(match led.run_named(typed)? {
        Named::Whole(id) | Named::Start(id) => id,
        Named::Nothing => typed.to_string(),
        Named::Ambiguous(ids) => anyhow::bail!(
            "`{typed}` begins {} runs on this box: {} — give enough of the id to name one",
            ids.len(),
            ids.join(", ")
        ),
        Named::TooShort(ids) => anyhow::bail!(
            "`{typed}` is shorter than the {SHORT_ID_CHARS} characters this box names a run by, \
             so it is not taken as {} — give the run's first {SHORT_ID_CHARS} characters or its whole id",
            ids.join(" or ")
        ),
    })
}

/// [`full_id`] against this box's ledger, read-only, for a verb the daemon
/// answers. A ledger this pane cannot open leaves the id as typed, for the
/// daemon to refuse by name if it names nothing.
fn named_on_this_box(typed: &str) -> anyhow::Result<String> {
    match Ledger::default_path().and_then(|p| Ledger::open_read_only(&p)) {
        Ok(led) => full_id(&led, typed),
        Err(_) => Ok(typed.to_string()),
    }
}

/// The whole of the decision, split from opening the ledger so every refusal it
/// makes is readable without one on disk.
fn retract(led: &mut Ledger, run_id: &str) -> anyhow::Result<String> {
    let Some(run) = led.run(run_id)? else {
        anyhow::bail!(
            "no run {run_id} on this box — `forge-runner status` shows the runs no master answers for"
        );
    };
    let Some(why) = run.release_refusal.clone() else {
        anyhow::bail!(
            "run {run_id} carries no refused release, so there is nothing here to retract — this \
             box last recorded it as {:?} with its checkout at {}",
            run.incarnation,
            run.worktree_path.display()
        );
    };
    if run.release_terminal_at.is_none() {
        anyhow::bail!(
            "run {run_id}'s release is refused but not given up on — this box is still trying it \
             every sweep, and the refusal it is standing on is: {why}"
        );
    }
    if !led.retract_release_refusal(run_id)? {
        anyhow::bail!("run {run_id}'s refusal could not be retracted — nothing was written");
    }
    let Some(after) = led.run(run_id)? else {
        anyhow::bail!(
            "run {run_id}'s refusal was retracted, and then the run could not be read back"
        );
    };
    // What happens next is what the sweep selects, read from the ledger the
    // sweep reads, never promised: a settled refusal's checkout is already
    // recorded returned, and no sweep takes such a row up again (ISS-1312
    // judge, finding L3).
    let swept = led.unclosed_runs()?.iter().any(|r| r.run_id == run_id);
    let next = match (after.released_as.as_deref(), swept) {
        (None, true) => "the next sweep will try the release again".to_string(),
        (None, false) => "no sweep selects it, so nothing will try the release again".to_string(),
        (Some(how), true) => format!(
            "there is no release left to try: its checkout is already recorded returned \
             ({how}); the next sweep still takes the run up to close what it holds open, its \
             session or its leases"
        ),
        (Some(how), false) => format!(
            "no sweep will take it up: its checkout is already recorded returned ({how}), so \
             nothing is left to release, and only the refusal is cleared from the row"
        ),
    };
    let ending = match (&run.ended_by, &after.ended_by) {
        (Some(_), None) => {
            "The ending that decision wrote is taken back, so the run is open again.".to_string()
        }
        (Some(_), Some(by)) => format!(
            "Its ending was not that decision's and is kept: ended by {by}, {}.",
            after
                .ended_reason
                .as_deref()
                .unwrap_or("no reason recorded")
        ),
        (None, _) => "It carried no ending, and carries none now.".to_string(),
    };
    Ok(format!(
        "run {run_id}: the refusal is retracted, and {next}.\n{ending}\n\
         It was given up on over: {why}"
    ))
}

async fn declare(
    sock: &std::path::Path,
    token: &str,
    o: &DeclareArgs,
) -> std::io::Result<control::ClaimReply> {
    control::request_run_declare(
        sock,
        token,
        control::Declare {
            project_id: &o.project,
            issue_keys: &o.issue,
            worktree_path: &o.worktree,
            role: o.role.as_deref(),
            requirements: &o.requirement,
            request: o.request.as_deref(),
            name: o.name.as_deref(),
            cut: o.cut.as_deref(),
            from: o.from.as_deref(),
            scope: o.scope.as_deref(),
            agent: o.agent.as_deref(),
            seated: super::pane_seat::seat_of(
                std::env::var(super::pane_seat::SEAT_ENV).ok().as_deref(),
            )
            .is_some(),
            dry_run: o.dry_run,
        },
    )
    .await
}

fn socket() -> anyhow::Result<std::path::PathBuf> {
    let cfg = Config::path()?;
    let path = cfg.with_file_name("control.sock");
    if !path.exists() {
        anyhow::bail!(
            "no control socket at {} — this pane was not started by a running forge-runner daemon",
            path.display()
        );
    }
    Ok(path)
}

pub async fn run(ctx: super::Ctx, args: Args) -> anyhow::Result<()> {
    // Not a pane's verb and not the daemon's: an operator types this one at a
    // shell, so it reads the ledger directly rather than asking for a control
    // capability no shell was issued.
    if let Command::Release(o) = &args.cmd {
        return release(&o.run_id);
    }
    // A read of the ledger, core and git, made as the person: no control capability is asked for,
    // and nothing is written anywhere.
    if let Command::Brief(o) = &args.cmd {
        let client = match super::api::rest_client(&ctx)? {
            Ok(c) => c,
            Err(why) => anyhow::bail!("{why}"),
        };
        println!("{}", brief::brief(&client, &o.run_id).await?);
        return Ok(());
    }
    if let Command::Owner(o) = &args.cmd {
        println!("{}", owner::answer(o)?);
        return Ok(());
    }
    if let Command::Declare(o) = &args.cmd {
        if o.issue.is_empty() && o.requirement.is_empty() && o.request.is_none() {
            anyhow::bail!("{}", control::DECLARE_NO_SUBJECT);
        }
    }
    let sock = socket()?;
    let token = session_tokens::token_from_env().map_err(|e| {
        anyhow::anyhow!("this pane carries no control capability: {e} — only a pane the daemon spawned can declare a run")
    })?;
    let reply = match &args.cmd {
        Command::Declare(o) => declare(&sock, &token, o).await?,
        Command::Choice(c) => {
            let run_id = named_on_this_box(&c.run_id)?;
            control::request_run_choice(&sock, &token, &run_id, &c.choice, &c.reason).await?
        }
        Command::Close(c) => {
            let run_id = named_on_this_box(&c.run_id)?;
            control::request_run_close(&sock, &token, &run_id, c.reason.as_deref(), c.cut_off)
                .await?
        }
        Command::Resume(r) => {
            let run_id = named_on_this_box(&r.run_id)?;
            control::request_run_resume(&sock, &token, &run_id).await?
        }
        Command::Release(_) | Command::Brief(_) | Command::Owner(_) => {
            unreachable!("answered above, before the socket is opened")
        }
    };
    if !reply.ok {
        anyhow::bail!(
            "{}",
            reply
                .reason
                .unwrap_or_else(|| "refused, with no reason given".into())
        );
    }
    match args.cmd {
        Command::Declare(o) if o.dry_run => {
            println!(
                "{}",
                reply
                    .reason
                    .as_deref()
                    .unwrap_or("dry run: nothing was recorded")
            );
        }
        Command::Declare(_) => {
            println!("{}", declared_id(reply.job_id)?);
            // Whether core holds the run yet (ISS-1036), on stderr: stdout is the id alone, which
            // a master reads into a variable.
            if let Some(at_core) = reply.reason.as_deref() {
                eprintln!("at core: {at_core}");
            }
        }
        Command::Choice(c) => println!(
            "run {} recorded as {}",
            reply.job_id.as_deref().unwrap_or(&c.run_id),
            c.choice
        ),
        Command::Close(c) => {
            let run_id = reply.job_id.as_deref().unwrap_or(&c.run_id);
            println!(
                "{}",
                closed(recorded_logins(run_id), &judge_dir::root(), run_id)
            );
            println!("{}", tree_said(recorded_run(run_id)));
            // What core did with the run's session, as the daemon's close found it (ISS-929):
            // `closed` is this box's record, and the session's own line says whether core's is.
            if let Some(at_core) = reply.reason.as_deref() {
                println!("at core: {at_core}");
            }
            if reply.deny {
                eprintln!(
                    "run close: run {run_id} is ended on this box, but core has not taken its close; the sweep sends it again"
                );
                std::process::exit(1);
            }
        }
        Command::Resume(_) => {
            println!("{}", reply.reason.as_deref().unwrap_or("resumed"));
        }
        Command::Release(_) | Command::Brief(_) | Command::Owner(_) => {
            unreachable!("answered above, before the socket is opened")
        }
    }
    Ok(())
}

/// The run `run_id` as this box's ledger records it, or why it could not be read.
fn recorded_run(run_id: &str) -> Result<Option<runner_core::ledger::Run>, String> {
    Ledger::default_path()
        .and_then(|p| Ledger::open_read_only(&p))
        .and_then(|led| led.run(run_id))
        .map_err(|e| e.to_string())
}

/// What `run close` says about the run's tree: an adopted one is left in place and why, and a tree
/// cut for the run is said to be the release's to give back (ISS-1016).
fn tree_said(run: Result<Option<runner_core::ledger::Run>, String>) -> String {
    use runner_core::ledger::TreeOrigin;
    match run {
        Ok(Some(run)) => match run.worktree_origin {
            TreeOrigin::Adopted => format!(
                "tree {} is left in place: {}",
                run.worktree_path.display(),
                TreeOrigin::Adopted.fate()
            ),
            TreeOrigin::Created => format!(
                "tree {}: {}",
                run.worktree_path.display(),
                TreeOrigin::Created.fate()
            ),
        },
        Ok(None) => "tree: this box's ledger no longer holds the run, so what becomes of its tree \
                     is not said here"
            .into(),
        Err(e) => format!(
            "tree: this box's ledger could not be read ({e}), so what becomes of the run's tree is \
             not said here"
        ),
    }
}

/// The judge logins `judge-login` recorded on `run_id` in this box's ledger, or why they could
/// not be read.
fn recorded_logins(run_id: &str) -> Result<Vec<std::path::PathBuf>, String> {
    Ledger::default_path()
        .and_then(|p| Ledger::open_read_only(&p))
        .and_then(|led| led.judge_dirs(run_id))
        .map_err(|e| e.to_string())
}

/// What `run close` says once the daemon has ended the run: that it is closed, and what became of
/// each test login `judge-login` recorded on it — or, for a run with none recorded, of
/// `forge-judge-<run>` under `root` (ISS-920). The run is closed whatever the removal came to; a
/// refused or failed removal is said beside it, naming the path and the error, and a run that
/// never logged in has nothing said about it.
fn closed(
    recorded: Result<Vec<std::path::PathBuf>, String>,
    root: &std::path::Path,
    run_id: &str,
) -> String {
    let mut said = format!("run {run_id} closed");
    for removal in judge_dir::remove_for_run(recorded, root, run_id) {
        if let Some(line) = removal.said() {
            said.push('\n');
            said.push_str(&line);
        }
    }
    said
}

fn declared_id(job_id: Option<String>) -> anyhow::Result<String> {
    job_id.ok_or_else(|| {
        anyhow::anyhow!(
            "the daemon accepted the declaration and named no run id — nothing can be closed or \
             resumed against it, so treat the run as undeclared and look in the daemon's journal \
             for what it recorded"
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_declare_help_says_from_is_taken_only_with_cut() {
        use clap::Args as _;
        let cmd = DeclareArgs::augment_args(clap::Command::new("declare"));
        let help = cmd
            .clone()
            .render_help()
            .to_string()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        assert!(
            help.contains("Taken only with `--cut`: given alone, the declare is refused"),
            "the declare help does not say --from needs --cut:\n{help}"
        );
        let base = [
            "declare",
            "--project",
            "forge",
            "--issue",
            "ISS-1",
            "--worktree",
            "/w",
        ];
        let alone = cmd
            .clone()
            .try_get_matches_from(base.iter().chain(&["--from", "dev"]));
        assert!(alone.is_err(), "--from without --cut was taken");
        let paired =
            cmd.try_get_matches_from(base.iter().chain(&["--cut", "b-1", "--from", "dev"]));
        assert!(paired.is_ok(), "--from with --cut was refused: {paired:?}");
    }

    fn declared(args: &[&str]) -> DeclareArgs {
        use clap::{Args as _, FromArgMatches as _};
        let cmd = DeclareArgs::augment_args(clap::Command::new("declare"));
        let matches = cmd
            .try_get_matches_from(args)
            .unwrap_or_else(|e| panic!("`run declare` refused {args:?}: {e}"));
        DeclareArgs::from_arg_matches(&matches).unwrap()
    }

    #[test]
    fn one_judge_declare_takes_every_issue_of_a_batch() {
        let batch: Vec<String> = (1..=7).map(|n| format!("ISS-{n}")).collect();
        let joined = batch.join(",");
        let base = [
            "declare",
            "--project",
            "forge",
            "--worktree",
            "/w",
            "--role",
            "qa",
        ];
        let listed = declared(&[&base[..], &["--issue", &joined]].concat());
        assert_eq!(listed.issue, batch);
        let repeated: Vec<&str> = batch.iter().flat_map(|k| ["--issue", k.as_str()]).collect();
        assert_eq!(declared(&[&base[..], &repeated].concat()).issue, batch);
    }

    #[test]
    fn the_judge_declare_the_guides_print_is_accepted() {
        let o = declared(&[
            "declare",
            "--project",
            "<slug>",
            "--issue",
            "<key>,<key>",
            "--name",
            "<what it does>",
            "--worktree",
            "<tree>",
            "--role",
            "qa",
        ]);
        assert_eq!(o.issue, ["<key>", "<key>"]);
        assert_eq!(o.role.as_deref(), Some("qa"));
    }

    /// A test ledger whose directory goes with it: before ISS-920 each run of these tests left a
    /// `forge-run-named-*` directory in `$TMPDIR` for good.
    struct HeldLedger(Ledger, std::path::PathBuf);
    impl std::ops::Deref for HeldLedger {
        type Target = Ledger;
        fn deref(&self) -> &Ledger {
            &self.0
        }
    }
    impl Drop for HeldLedger {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.1);
        }
    }

    fn ledger_with(name: &str, ids: &[&str]) -> HeldLedger {
        let dir =
            std::env::temp_dir().join(format!("forge-run-named-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut led = Ledger::open(&dir.join("ledger.sqlite")).unwrap();
        for (n, id) in ids.iter().enumerate() {
            led.create_run_group(runner_core::ledger::NewRun {
                run_id: (*id).into(),
                project_id: "p".into(),
                master_session_id: format!("m{n}"),
                worktree_path: format!("/r/w{n}").into(),
                boot_id: "b".into(),
                issue_keys: vec![format!("ISS-{n}")],
                role: None,
                requirements: Vec::new(),
                request: None,
                name: None,
                worktree_origin: runner_core::ledger::TreeOrigin::Adopted,
                worktree_base: None,
                tree_project: None,
            })
            .unwrap();
        }
        HeldLedger(led, dir)
    }

    #[test]
    fn a_run_is_named_by_its_whole_id_or_the_first_eight_characters_of_one() {
        let led = ledger_with(
            "one",
            &[
                "296f5496-870e-428f-b386-d1c6007bfd9c",
                "70d69d6e-1111-4222-8333-944455556666",
            ],
        );
        assert_eq!(
            full_id(&led, "296f5496").unwrap(),
            "296f5496-870e-428f-b386-d1c6007bfd9c"
        );
        assert_eq!(
            full_id(&led, "296f5496-870e").unwrap(),
            "296f5496-870e-428f-b386-d1c6007bfd9c"
        );
        assert_eq!(
            full_id(&led, "70d69d6e-1111-4222-8333-944455556666").unwrap(),
            "70d69d6e-1111-4222-8333-944455556666"
        );
        // An id that names nothing goes on as typed, and its verb refuses it as before.
        assert_eq!(full_id(&led, "deadbeef").unwrap(), "deadbeef");
        assert_eq!(full_id(&led, "no-such-run").unwrap(), "no-such-run");
        let short = full_id(&led, "296f").unwrap_err().to_string();
        assert!(short.contains("shorter than the 8 characters"), "{short}");
        assert!(
            short.contains("296f5496-870e-428f-b386-d1c6007bfd9c"),
            "{short}"
        );
    }

    #[test]
    fn a_start_that_begins_two_runs_is_refused_naming_both() {
        let led = ledger_with(
            "two",
            &[
                "296f5496-aaaa-4000-8000-000000000001",
                "296f5496-bbbb-4000-8000-000000000002",
            ],
        );
        let why = full_id(&led, "296f5496").unwrap_err().to_string();
        assert!(why.contains("begins 2 runs"), "{why}");
        assert!(
            why.contains("296f5496-aaaa-4000-8000-000000000001")
                && why.contains("296f5496-bbbb-4000-8000-000000000002"),
            "{why}"
        );
        assert_eq!(
            full_id(&led, "296f5496-b").unwrap(),
            "296f5496-bbbb-4000-8000-000000000002"
        );
    }
    /// A `$TMPDIR` of the test's own, under the one the code reads, removed when it ends.
    struct TmpRoot(std::path::PathBuf);
    impl TmpRoot {
        fn new(name: &str) -> Self {
            let p =
                judge_dir::root().join(format!("forge-run-close-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&p);
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        /// What `judge-login` leaves for `run`: its directory with one file in it.
        fn plant(&self, run: &str) -> std::path::PathBuf {
            let d = judge_dir::dir(&self.0, run).unwrap();
            std::fs::create_dir_all(&d).unwrap();
            std::fs::write(d.join("x.json"), "{}").unwrap();
            d
        }
    }
    impl Drop for TmpRoot {
        fn drop(&mut self) {
            #[cfg(unix)]
            for entry in std::fs::read_dir(&self.0).into_iter().flatten().flatten() {
                use std::os::unix::fs::PermissionsExt;
                let _ =
                    std::fs::set_permissions(entry.path(), std::fs::Permissions::from_mode(0o700));
            }
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const JUDGED: &str = "f1b18bd5-870e-428f-b386-d1c6007bfd9c";
    const NEIGHBOUR: &str = "cbfc71ed-1111-4222-8333-944455556666";

    #[test]
    fn closing_a_declared_run_removes_its_judge_login_and_says_so() {
        let led = ledger_with("judged", &[JUDGED, NEIGHBOUR]);
        let root = TmpRoot::new("judged");
        let mine = root.plant(JUDGED);
        let theirs = root.plant(NEIGHBOUR);
        // closed by the short id a master types, named whole as the daemon answers it
        let run_id = full_id(&led, "f1b18bd5").unwrap();
        let said = closed(Ok(vec![]), &root.0, &run_id);
        assert!(!mine.exists(), "{said}");
        assert_eq!(
            said,
            format!(
                "run {JUDGED} closed\nremoved {}: the test session its judge was handed",
                mine.display()
            )
        );
        // another run's login is its own close's to remove
        assert!(theirs.join("x.json").exists());
    }

    #[test]
    fn a_run_that_never_logged_in_closes_with_nothing_said_about_it() {
        let root = TmpRoot::new("never");
        assert_eq!(
            closed(Ok(vec![]), &root.0, JUDGED),
            format!("run {JUDGED} closed")
        );
    }

    #[test]
    fn a_hostile_run_id_is_refused_and_removes_nothing() {
        let root = TmpRoot::new("hostile");
        let inner = root.0.join("inner");
        let kept = judge_dir::dir(&inner, JUDGED).unwrap();
        std::fs::create_dir_all(&kept).unwrap();
        std::fs::write(kept.join("x.json"), "{}").unwrap();
        let outside = root.0.join("forge-judge-x");
        std::fs::create_dir_all(&outside).unwrap();
        for hostile in [
            "../forge-judge-x",
            "..",
            "x/../..",
            "/etc",
            &format!("{JUDGED}/.."),
        ] {
            let said = closed(Ok(vec![]), &inner, hostile);
            assert!(
                said.starts_with(&format!("run {hostile} closed\n")),
                "{said}"
            );
            assert!(said.contains("is no run id"), "{said}");
        }
        assert!(kept.join("x.json").exists());
        assert!(outside.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_removal_that_fails_still_closes_and_names_the_path_and_the_error() {
        use std::os::unix::fs::PermissionsExt;
        let root = TmpRoot::new("readonly");
        let d = root.plant(JUDGED);
        std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o500)).unwrap();
        if std::fs::write(d.join("probe"), "").is_ok() {
            // root ignores the mode, so there is no failure to plant here
            return;
        }
        let said = closed(Ok(vec![]), &root.0, JUDGED);
        let mut lines = said.lines();
        assert_eq!(lines.next(), Some(format!("run {JUDGED} closed").as_str()));
        let why = lines.next().unwrap();
        assert!(why.contains(&d.display().to_string()), "{why}");
        assert!(why.contains("Permission denied"), "{why}");
        assert!(d.join("x.json").exists());
    }
    /// The login a judge's pane wrote under its own `$TMPDIR` and recorded on the run is the one
    /// `run close` removes, whatever `$TMPDIR` the close is typed under (ISS-920).
    #[test]
    fn closing_removes_the_recorded_login_wherever_the_pane_wrote_it() {
        let led = ledger_with("recorded", &[JUDGED]);
        let pane = TmpRoot::new("pane");
        let closer = TmpRoot::new("closer");
        let login = pane.plant(JUDGED);
        let recorded = judge_dir::record(&led, JUDGED, &login).unwrap();
        let said = closed(
            led.judge_dirs(JUDGED).map_err(|e| e.to_string()),
            &closer.0,
            JUDGED,
        );
        assert!(!login.exists(), "{said}");
        assert_eq!(
            said,
            format!(
                "run {JUDGED} closed\nremoved {}: the test session its judge was handed",
                recorded.display()
            )
        );
        // a record that breaks the rule is refused by name and removes nothing
        let other = pane.plant(NEIGHBOUR);
        let said = closed(Ok(vec![other.clone()]), &closer.0, JUDGED);
        assert!(said.contains("is not named forge-judge-"), "{said}");
        assert!(other.join("x.json").exists());
    }

    /// ISS-1016: the close of a run declared over a tree that already stood says the tree is left
    /// in place and why; the close of one whose tree was cut for it says the release takes it.
    #[test]
    fn a_close_says_an_adopted_tree_is_left_in_place_and_why() {
        let led = ledger_with("tree-said", &[JUDGED]);
        let adopted = tree_said(led.run(JUDGED).map_err(|e| e.to_string()));
        assert!(
            adopted
                .starts_with("tree /r/w0 is left in place: it stood before this run was declared"),
            "{adopted}"
        );
        assert!(
            adopted.contains("no close, release or reaper removes it"),
            "{adopted}"
        );
        let mut cut = led.run(JUDGED).unwrap().unwrap();
        cut.worktree_origin = runner_core::ledger::TreeOrigin::Created;
        let created = tree_said(Ok(Some(cut)));
        assert!(
            created.starts_with("tree /r/w0: it was cut for this run"),
            "{created}"
        );
        assert!(!created.contains("left in place"), "{created}");
        assert!(tree_said(Err("locked".into())).contains("could not be read (locked)"));
    }

    #[test]
    fn a_declare_with_no_issue_is_sent_to_the_product_debt_section() {
        use clap::Args as _;
        let cmd = DeclareArgs::augment_args(clap::Command::new("declare"));
        let help = cmd
            .clone()
            .render_help()
            .to_string()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        assert!(
            help.contains("a draft checked against the code and brought to an accepted revision"),
            "{help}"
        );
        assert!(help.contains("guides/room-agent-record.md"), "{help}");
        let bare = cmd.try_get_matches_from(["declare", "--project", "forge", "--worktree", "/w"]);
        assert!(
            bare.is_ok(),
            "clap refused before the named refusal: {bare:?}"
        );
        assert!(control::DECLARE_NO_SUBJECT
            .contains("Product debt section of `forge-runner api guides/room-agent-record.md`"));
        assert!(control::DECLARE_NO_SUBJECT.contains("stale designs under one design-only issue"));
        assert!(!control::DECLARE_NO_SUBJECT.contains("with no issue filed"));
    }

    #[test]
    fn one_declare_takes_several_requirements() {
        use clap::{Args as _, FromArgMatches as _};
        let parse = |args: &[&str]| {
            let cmd = DeclareArgs::augment_args(clap::Command::new("declare"));
            let base = ["declare", "--project", "forge", "--worktree", "/w"];
            let matches = cmd
                .try_get_matches_from([&base[..], args].concat())
                .unwrap_or_else(|e| panic!("`run declare` refused {args:?}: {e}"));
            DeclareArgs::from_arg_matches(&matches).unwrap().requirement
        };
        let two = ["REQ-1", "REQ-2"];
        assert_eq!(
            parse(&["--requirement", "REQ-1", "--requirement", "REQ-2"]),
            two
        );
        assert_eq!(parse(&["--requirement", "REQ-1,REQ-2"]), two);
    }
}
