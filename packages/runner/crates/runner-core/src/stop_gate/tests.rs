use super::*;
use std::path::PathBuf;

fn row(action: &str, at_ms: i64, to: Option<&str>) -> Activity {
    Activity {
        action: action.into(),
        at_ms,
        to: to.map(str::to_string),
    }
}

fn take(at_ms: i64) -> Activity {
    row("issue.statusChanged", at_ms, Some("in_progress"))
}

#[test]
fn a_write_after_the_take_and_the_declaration_is_written() {
    let rows = [
        row("comment.created", 300, None),
        take(200),
        row("record.wave", 150, None),
    ];
    assert_eq!(written_since(&rows, 100), Since::Written);
    let rows = [row("issue.updated", 300, None), take(200)];
    assert_eq!(
        written_since(&rows, 100),
        Since::Written,
        "a workState write counts"
    );
}

#[test]
fn nothing_but_the_take_and_the_masters_wave_record_is_unwritten() {
    let rows = [
        row("record.wave", 300, None),
        take(200),
        row("comment.created", 50, None),
    ];
    assert_eq!(written_since(&rows, 100), Since::Unwritten);
}

#[test]
fn a_write_before_the_declaration_does_not_speak_for_a_run_dispatched_later() {
    // An earlier run took it at 200 and wrote at 300; this run was declared at 400.
    let rows = [row("comment.created", 300, None), take(200)];
    assert_eq!(written_since(&rows, 400), Since::Unwritten);
}

#[test]
fn a_write_between_the_declaration_and_the_take_does_not_speak_for_the_take() {
    // Declared at 100; the master wrote on the issue at 150; the run took it at
    // 200 and has written nothing since. The take is the later of the two, so
    // the write at 150 is before it and does not count.
    let rows = [take(200), row("comment.created", 150, None)];
    assert_eq!(written_since(&rows, 100), Since::Unwritten);
    let rows = [
        take(200),
        row("record.decision", 180, None),
        row("record.wave", 120, None),
    ];
    assert_eq!(written_since(&rows, 100), Since::Unwritten);
    // The same write after the take counts.
    let rows = [row("comment.created", 250, None), take(200)];
    assert_eq!(written_since(&rows, 100), Since::Written);
}

#[test]
fn a_status_move_is_not_a_write_and_a_page_without_a_decision_reads_further() {
    let rows = [
        row("issue.statusChanged", 300, Some("open")),
        row("record.wave", 250, None),
    ];
    assert_eq!(written_since(&rows, 100), Since::ReadFurther);
    assert_eq!(written_since(&[], 100), Since::ReadFurther);
}

fn standing(pid: u32, command: &str) -> Standing {
    Standing {
        pid,
        command: command.into(),
        started_at: 0,
        run: None,
        session: None,
        ppid: 0,
        parent: String::new(),
        other_pane: false,
    }
}

fn facts<'a>(tree: &'a Path, issues: Vec<(String, Issue)>) -> Facts<'a> {
    Facts {
        run_id: "296f5496-870e-428f-b386-d1c6007bfd9c",
        agent: "agent-297",
        tree,
        tree_held: TreeHeld::Own,
        session: None,
        runner: "/opt/forge runner/bin/forge-runner",
        issues,
        dirty: Ok(vec![]),
        standing: Ok(vec![]),
        refused_in_a_row: 0,
    }
}

fn refused(v: &Verdict) -> &str {
    match &v.outcome {
        Outcome::Refused(r) => r,
        other => panic!("not refused: {other:?}"),
    }
}

#[test]
fn a_held_issue_with_nothing_written_refuses_naming_its_condition_and_the_issue() {
    let tree = PathBuf::from("/r/.claude/worktrees/ISS-297");
    let v = decide(&facts(
        &tree,
        vec![
            (
                "ISS-297".into(),
                Issue::HeldUnwritten {
                    id: "0d9e6010".into(),
                },
            ),
            ("ISS-298".into(), Issue::HeldWritten),
        ],
    ));
    let r = refused(&v);
    assert_eq!(v.conditions, vec![Condition::HeldUnwritten]);
    assert!(
        r.contains("STOP_HELD_UNWRITTEN: ISS-297 is in_progress"),
        "{r}"
    );
    assert!(r.contains("issues/0d9e6010/comments"), "{r}");
    assert!(!r.contains("ISS-298"), "{r}");
    assert!(r.contains("run 296f5496,"), "{r}");
    // ISS-1366: the stop names the subagent the run is bound to, and the way
    // out for one held to issues it never took.
    assert!(r.contains("subagent agent-297"), "{r}");
    assert!(
        r.contains("forge-runner run close 296f5496-870e-428f-b386-d1c6007bfd9c"),
        "{r}"
    );
}

/// ISS-1251: a dirty tree is never lost (the box keeps it and names it), so
/// it holds no stop on its own; it is named in the journal the master reads.
#[test]
fn a_dirty_tree_alone_passes_and_is_journalled() {
    let tree = PathBuf::from("/r/wt");
    let mut f = facts(&tree, vec![]);
    f.dirty = Ok(vec!["a.rs".into()]);
    let v = decide(&f);
    assert_eq!(v.outcome, Outcome::Passed);
    assert_eq!(v.conditions, vec![Condition::WorktreeDirty]);
    let line = journal_line(7, "r1", &v);
    assert!(line.contains(r#""outcome":"passed""#), "{line}");
    assert!(line.contains("STOP_WORKTREE_DIRTY"), "{line}");
}

fn held(tree: &Path) -> Facts<'_> {
    facts(
        tree,
        vec![("ISS-1".into(), Issue::HeldUnwritten { id: "u".into() })],
    )
}

#[test]
fn a_dirty_tree_beside_a_refusal_is_named_with_its_tree_and_paths() {
    let tree = PathBuf::from("/r/wt");
    let mut f = held(&tree);
    let paths: Vec<Uncommitted> = (0..12).map(|i| format!("f{i}.rs").into()).collect();
    f.dirty = Ok(paths);
    let v = decide(&f);
    let r = refused(&v);
    assert_eq!(
        v.conditions,
        vec![Condition::HeldUnwritten, Condition::WorktreeDirty]
    );
    assert!(
        r.contains("STOP_WORKTREE_DIRTY alone never holds a stop"),
        "{r}"
    );
    assert!(
        r.contains("STOP_WORKTREE_DIRTY: /r/wt has uncommitted changes: f0.rs, f1.rs"),
        "{r}"
    );
    assert!(r.contains("f9.rs, and 2 more."), "{r}");
    let sentence = r
        .lines()
        .find(|l| l.contains("STOP_WORKTREE_DIRTY"))
        .unwrap();
    assert!(!sentence.contains("f10.rs"), "{sentence}");
    // The sentence shows ten; the command stages every path the gate saw.
    let staged = r.lines().find(|l| l.starts_with("git -C")).unwrap();
    assert!(staged.contains(" f9.rs f10.rs f11.rs && "), "{staged}");
}

#[test]
fn a_process_standing_refuses_naming_its_pid_and_command() {
    let tree = PathBuf::from("/r/wt");
    let mut f = facts(&tree, vec![]);
    f.standing = Ok(vec![standing(4242, "node server.js")]);
    let v = decide(&f);
    let r = refused(&v);
    assert_eq!(v.conditions, vec![Condition::ProcessRunning]);
    assert!(
        r.contains("STOP_PROCESS_RUNNING: A process started since this run was declared still stands in /r/wt: pid 4242 (node server.js)."),
        "{r}"
    );
    assert!(r.contains("`kill 4242`"), "{r}");
}

const RUN: &str = "296f5496-870e-428f-b386-d1c6007bfd9c";

fn marked(pid: u32, command: &str, run: &str) -> Standing {
    Standing {
        run: Some(run.into()),
        ..standing(pid, command)
    }
}

/// FB-787's checkout: a qa judge declared with no tree of its own, over the
/// repository's main working tree that its master works in.
fn judge_in_the_shared_checkout(tree: &Path) -> Facts<'_> {
    let mut f = facts(tree, vec![]);
    f.tree_held = TreeHeld::Shared(format!(
        "{} is the repository's main working tree",
        tree.display()
    ));
    f
}

/// ISS-1374: the master's git fetch and its prepush in a worktree nested in
/// the checkout started after the judge was declared, and stand in the tree it
/// was declared over; neither is the judge's, so it stops on its first try.
#[test]
fn a_masters_process_in_the_shared_checkout_does_not_hold_a_tree_less_judge() {
    let tree = PathBuf::from("/home/dev/forge/projects/epodsystem-core");
    let mut f = judge_in_the_shared_checkout(&tree);
    f.standing = Ok(vec![
        standing(1_833_700, "git fetch glab-resolve"),
        standing(1_833_812, "bash ./scripts/prepush.sh"),
        standing(1_833_900, "tail --pid=1833630 -f /dev/null"),
    ]);
    let v = decide(&f);
    assert_eq!(v.outcome, Outcome::Passed, "{v:?}");
    assert!(v.conditions.is_empty(), "{v:?}");
    // Held to nothing it can know as its own, it says so where the hook prints.
    let said = v.unread.join("\n");
    assert!(said.contains("main working tree"), "{said}");
    assert!(said.contains(&format!("FORGE_RUN={RUN}")), "{said}");
    assert!(said.contains("3 processes"), "{said}");
    assert!(
        !said.contains("  "),
        "the line reads as one sentence: {said}"
    );
}

/// A process systemd --user parents in the checkout (a credential helper, a
/// compose its master started) carries no mark of this run: not the judge's.
#[test]
fn a_systemd_parented_process_in_the_shared_checkout_does_not_hold_it() {
    let tree = PathBuf::from("/home/dev/forge/projects/epodsystem-core");
    let mut f = judge_in_the_shared_checkout(&tree);
    f.standing = Ok(vec![
        standing(6_900, "git-credential-glab get"),
        marked(6_901, "docker compose up", "93b1f1b0-another-run"),
    ]);
    let v = decide(&f);
    assert_eq!(v.outcome, Outcome::Passed, "{v:?}");
}

/// The judge's own child, started with the run's id exported, still holds it,
/// and it alone is named.
#[test]
fn a_runs_own_child_in_the_shared_checkout_still_holds_it() {
    let tree = PathBuf::from("/home/dev/forge/projects/epodsystem-core");
    let mut f = judge_in_the_shared_checkout(&tree);
    f.standing = Ok(vec![
        standing(1_833_700, "git fetch glab-resolve"),
        marked(1_900_001, "pnpm dev --port 5199", RUN),
    ]);
    let v = decide(&f);
    let r = refused(&v);
    assert_eq!(v.conditions, vec![Condition::ProcessRunning]);
    assert!(r.contains("pid 1900001 (pnpm dev --port 5199)"), "{r}");
    assert!(r.contains("`kill 1900001`"), "{r}");
    assert!(!r.contains("1833700"), "{r}");
}

/// In the run's own tree a process it left is still held whoever parents it
/// now (a dev server backgrounded with `&` is re-parented the moment its shell
/// exits), and a process another run marked as its own is that run's.
#[test]
fn in_its_own_tree_a_run_is_held_to_what_it_left_and_not_to_another_runs() {
    let tree = PathBuf::from("/r/.claude/worktrees/ISS-1374");
    let mut f = facts(&tree, vec![]);
    f.standing = Ok(vec![
        standing(4242, "node server.js"),
        marked(4243, "docker compose up", RUN),
        marked(4244, "vitest", "another-run"),
    ]);
    let v = decide(&f);
    let r = refused(&v);
    assert!(r.contains("2 processes"), "{r}");
    assert!(r.contains("`kill 4242 4243`"), "{r}");
    assert!(!r.contains("4244"), "{r}");
    // what it is not held to is said where the hook prints
    assert!(v.unread.join("\n").contains("1 process standing"), "{v:?}");
}

const JUDGE_SESSION: &str = "7c1d0e52-judge-session";
const GATE_SESSION: &str = "b94a2f10-other-session";

fn of_session(pid: u32, command: &str, session: &str) -> Standing {
    Standing {
        session: Some(session.into()),
        ..standing(pid, command)
    }
}

/// FB-857 / ISS-1459: a qa judge declared over a linked worktree (its own tree
/// kind) that another session's full gate still uses. The gate started after
/// the declaration, carries that session's id and no mark of this run.
fn judge_over_a_worktree_in_use(tree: &Path) -> Facts<'_> {
    let mut f = facts(tree, vec![]);
    f.session = Some(JUDGE_SESSION);
    f
}

#[test]
fn another_sessions_gate_in_a_declared_worktree_does_not_hold_the_judge() {
    let tree = PathBuf::from("/r/.claude/worktrees/gate-0333");
    let mut f = judge_over_a_worktree_in_use(&tree);
    f.standing = Ok((0..13)
        .map(|i| of_session(9_000 + i, "pnpm verify", GATE_SESSION))
        .collect());
    let v = decide(&f);
    assert_eq!(v.outcome, Outcome::Passed, "{v:?}");
    assert!(v.conditions.is_empty(), "{v:?}");
    let said = v.unread.join("\n");
    assert!(said.contains("13 processes"), "{said}");
    assert!(said.contains("another session"), "{said}");
}

/// ISS-1461 (L-175): a process that carries no Claude Code session at all (a
/// git fetch and credential helper systemd --user starts, a gate script a
/// person or a timer launched) was started by no session, so by none of this
/// run's: it is not the run's, whoever parents it and wherever it stands.
#[test]
fn a_process_no_session_started_in_a_declared_worktree_does_not_hold_the_judge() {
    let tree = PathBuf::from("/r/.claude/worktrees/batch-release-v1.6");
    let mut f = judge_over_a_worktree_in_use(&tree);
    f.standing = Ok(vec![
        standing(6_900, "git fetch glab-resolve"),
        standing(6_901, "git-credential-glab get"),
        standing(6_902, "bash ./scripts/prepush.sh"),
        standing(6_903, "docker compose up"),
    ]);
    let v = decide(&f);
    assert_eq!(v.outcome, Outcome::Passed, "{v:?}");
    assert!(v.conditions.is_empty(), "{v:?}");
    let said = v.unread.join("\n");
    assert!(said.contains("4 processes"), "{said}");
}

#[test]
fn a_process_the_run_marked_is_still_held_beside_another_sessions_gate() {
    let tree = PathBuf::from("/r/.claude/worktrees/gate-0333");
    let mut f = judge_over_a_worktree_in_use(&tree);
    f.standing = Ok(vec![
        of_session(9_000, "pnpm verify", GATE_SESSION),
        // the run's own dev server: its run mark wins over any session reading
        Standing {
            run: Some(RUN.into()),
            ..of_session(9_100, "pnpm dev --port 5199", GATE_SESSION)
        },
        // the judge's session, no run mark: ambiguous, so held as before
        of_session(9_200, "node server.js", JUDGE_SESSION),
        // no session at all: no session started it (ISS-1461)
        standing(9_300, "vitest"),
    ]);
    let v = decide(&f);
    let r = refused(&v);
    assert_eq!(v.conditions, vec![Condition::ProcessRunning]);
    assert!(r.contains("`kill 9100 9200`"), "{r}");
    assert!(!r.contains("9000") && !r.contains("9300"), "{r}");
}

#[test]
fn a_refusal_teaches_telling_the_runs_processes_from_others_and_never_orders_a_blind_kill() {
    let tree = PathBuf::from("/r/wt");
    let mut f = facts(&tree, vec![]);
    f.standing = Ok(vec![standing(4242, "node server.js")]);
    let r = refused(&decide(&f)).to_string();
    assert!(
        r.contains("never stop one you cannot show you started") && r.contains("FORGE_RUN"),
        "{r}"
    );
    assert!(r.contains("tell your master"), "{r}");
    assert!(!r.contains("or stop it (`kill"), "{r}");
}

#[test]
fn every_condition_standing_is_named_in_one_refusal() {
    let tree = PathBuf::from("/r/wt");
    let mut f = facts(
        &tree,
        vec![("ISS-1".into(), Issue::HeldUnwritten { id: "u".into() })],
    );
    f.dirty = Ok(vec!["a".into()]);
    f.standing = Ok(vec![standing(1, "a"), standing(2, "b")]);
    let v = decide(&f);
    assert_eq!(
        v.conditions,
        vec![
            Condition::HeldUnwritten,
            Condition::WorktreeDirty,
            Condition::ProcessRunning
        ]
    );
    assert!(refused(&v).contains("2 processes started since this run was declared still stand"));
}

#[test]
fn a_clear_run_passes_and_what_could_not_be_read_refuses_nothing() {
    let tree = PathBuf::from("/r/wt");
    assert_eq!(
        decide(&facts(&tree, vec![("ISS-1".into(), Issue::NotHeld)])).outcome,
        Outcome::Passed
    );
    let mut f = facts(
        &tree,
        vec![("ISS-1".into(), Issue::Unread("core: 502".into()))],
    );
    f.dirty = Err("git did not answer".into());
    f.standing = Err("no /proc".into());
    let v = decide(&f);
    assert_eq!(v.outcome, Outcome::Passed);
    assert_eq!(
        v.unread,
        vec![
            "ISS-1: core: 502".to_string(),
            "the worktree: git did not answer".to_string(),
            "the process table: no /proc".to_string()
        ]
    );
}

#[test]
fn the_bound_lets_the_stop_after_the_last_refusal_through_and_says_so() {
    let tree = PathBuf::from("/r/wt");
    let mut f = facts(&tree, vec![]);
    f.standing = Ok(vec![standing(1, "a")]);
    f.refused_in_a_row = STOP_BOUND - 1;
    assert!(refused(&decide(&f)).contains(&format!("refusal {STOP_BOUND} of {STOP_BOUND}")));
    f.refused_in_a_row = STOP_BOUND;
    let v = decide(&f);
    assert_eq!(v.outcome, Outcome::LetGo);
    assert_eq!(v.conditions, vec![Condition::ProcessRunning]);
    let line = journal_line(7, "r1", &v);
    assert!(line.contains(r#""outcome":"let_go""#), "{line}");
    assert!(line.contains("STOP_PROCESS_RUNNING"), "{line}");
}

#[test]
fn refusals_in_a_row_count_one_run_and_reset_on_any_other_outcome() {
    let v = |o: Outcome| Verdict {
        outcome: o,
        conditions: vec![],
        unread: vec![],
    };
    let refused = journal_line(1, "r1", &v(Outcome::Refused("x".into())));
    let other = journal_line(2, "r2", &v(Outcome::Refused("x".into())));
    let passed = journal_line(3, "r1", &v(Outcome::Passed));
    let journal = [
        refused.as_str(),
        refused.as_str(),
        passed.as_str(),
        refused.as_str(),
        other.as_str(),
        "not json",
        refused.as_str(),
    ]
    .join("\n");
    assert_eq!(refused_in_a_row(&journal, "r1"), 2);
    assert_eq!(refused_in_a_row(&journal, "r2"), 1);
    assert_eq!(refused_in_a_row("", "r1"), 0);
}

#[test]
fn porcelain_names_each_changed_path_once() {
    let z = " M src/a.rs\0?? new.txt\0R  b.rs\0old-b.rs\0 D gone.rs\0D  rm.rs\0D  cached.rs\0?? cached.rs\0AD added-gone.rs\0";
    let read = porcelain_paths(z);
    assert_eq!(
        read.iter().map(|u| u.path.as_str()).collect::<Vec<_>>(),
        vec![
            "src/a.rs",
            "new.txt",
            "b.rs",
            "gone.rs",
            "rm.rs",
            "cached.rs",
            "added-gone.rs"
        ]
    );
    // Only `git rm`'s deletion is gone from both index and tree; `git rm
    // --cached` leaves the file in the tree, and `AD` leaves it in the index.
    assert_eq!(
        read.iter()
            .filter(|u| u.staged_gone)
            .map(|u| u.path.as_str())
            .collect::<Vec<_>>(),
        vec!["rm.rs"]
    );
    assert!(porcelain_paths("").is_empty());
}

/// A deletion `git rm` staged matches no pathspec, so naming it on the
/// `git add` line fails the whole line (exit 128): it is named in the
/// sentence and left off the line, and the commit takes it as staged.
#[test]
fn a_staged_deletion_is_named_but_left_off_the_add_line() {
    let tree = PathBuf::from("/r/wt");
    let mut f = held(&tree);
    f.dirty = Ok(vec![
        "kept.rs".into(),
        Uncommitted {
            path: "work.rs".into(),
            staged_gone: true,
        },
    ]);
    let r = refused(&decide(&f)).to_string();
    assert!(r.contains("uncommitted changes: kept.rs, work.rs."), "{r}");
    assert!(r.contains("the commit takes it as staged"), "{r}");
    assert_eq!(
        heredoc(&r, "git -C"),
        vec![
            "git -C /r/wt add -A -- kept.rs && git -C /r/wt commit -F - <<'FORGE_TEXT'",
            COMMIT_TEXT,
            TEXT_END,
        ]
    );

    f.dirty = Ok(vec![Uncommitted {
        path: "work.rs".into(),
        staged_gone: true,
    }]);
    let r = refused(&decide(&f)).to_string();
    assert!(
        r.contains("every change is a deletion already staged"),
        "{r}"
    );
    assert!(
        !r.contains("git add"),
        "an empty `git add -A --` stages everything:\n{r}"
    );
    assert_eq!(
        heredoc(&r, "git -C"),
        vec![
            "git -C /r/wt commit -F - <<'FORGE_TEXT'",
            COMMIT_TEXT,
            TEXT_END
        ]
    );
}

/// The lines of a refusal from the one starting `starts` through the heredoc
/// terminator: the command a run is told to run, as it reads.
fn heredoc<'r>(r: &'r str, starts: &str) -> Vec<&'r str> {
    let lines: Vec<&str> = r.lines().skip_while(|l| !l.starts_with(starts)).collect();
    let end = lines
        .iter()
        .position(|l| *l == TEXT_END)
        .unwrap_or_else(|| panic!("no `{starts}` heredoc closed by {TEXT_END} in:\n{r}"));
    lines[..=end].to_vec()
}

/// The text a run puts in a hint travels in a quoted heredoc, so nothing in it
/// is the run's to quote; `stop_hints_through_sh.rs` runs both through `sh`.
#[test]
fn the_held_hint_reads_the_comment_from_a_quoted_heredoc_through_the_judging_binary() {
    let tree = PathBuf::from("/r/wt");
    let v = decide(&facts(
        &tree,
        vec![(
            "ISS-297".into(),
            Issue::HeldUnwritten {
                id: "0d9e6010-b39a-41c3-8702-1d1eab933311".into(),
            },
        )],
    ));
    let r = refused(&v);
    assert_eq!(
        heredoc(r, "'/opt/forge runner/bin/forge-runner' api"),
        vec![
            "'/opt/forge runner/bin/forge-runner' api issues/0d9e6010-b39a-41c3-8702-1d1eab933311/comments -f body=@- <<'FORGE_TEXT'",
            HELD_TEXT,
            TEXT_END,
        ]
    );
    assert!(
        r.contains("apostrophes, quotes and line breaks need no escaping"),
        "{r}"
    );
    assert!(
        !r.contains(" -d "),
        "the hint still asks for hand-quoted JSON:\n{r}"
    );
}

#[test]
fn the_dirty_hint_names_removing_scratch_first_and_quotes_the_tree_as_one_word() {
    let tree = PathBuf::from("/r/a tree/it's");
    let mut f = held(&tree);
    f.dirty = Ok(vec!["notes.tmp".into(), "src/it's.rs".into()]);
    let v = decide(&f);
    let r = refused(&v);
    assert!(
        r.contains(
            "first delete what the run made and no longer needs (scratch files, logs, \
                    output) and take those paths out of the `git add` line"
        ),
        "{r}"
    );
    assert_eq!(
        heredoc(r, "git -C"),
        vec![
            r#"git -C '/r/a tree/it'\''s' add -A -- notes.tmp 'src/it'\''s.rs' && git -C '/r/a tree/it'\''s' commit -F - <<'FORGE_TEXT'"#,
            COMMIT_TEXT,
            TEXT_END,
        ]
    );
}

#[test]
fn a_plain_path_is_left_bare_and_any_other_is_one_shell_word() {
    assert_eq!(
        sh_quote("/r/.claude/worktrees/ISS-297"),
        "/r/.claude/worktrees/ISS-297"
    );
    assert_eq!(sh_quote("/r/a b"), "'/r/a b'");
    assert_eq!(sh_quote("it's"), r#"'it'\''s'"#);
    assert_eq!(sh_quote(""), "''");
}

/// ISS-1504 / FB-889: a `node scripts/test.mjs` another session's pane started
/// stood in the run's own tree and was named as the run's; the master followed
/// "Clear it" and killed it.
#[test]
fn another_panes_process_in_the_tree_is_not_named_and_the_run_own_is_with_its_parent() {
    let tree = PathBuf::from("/r/.claude/worktrees/iss1504a");
    let mut f = facts(&tree, vec![]);
    f.standing = Ok(vec![
        Standing {
            ppid: 809_000,
            parent: "bash -lc cd /r/.claude/worktrees/iss1504a && node scripts/test.mjs".into(),
            other_pane: true,
            ..standing(809_304, "node scripts/test.mjs")
        },
        Standing {
            ppid: 700,
            parent: "bash".into(),
            ..standing(810_001, "pnpm dev --port 5199")
        },
    ]);
    let v = decide(&f);
    let r = refused(&v);
    assert!(
        r.contains("pid 810001 (pnpm dev --port 5199, parent pid 700 (bash))"),
        "{r}"
    );
    assert!(!r.contains("809304"), "{r}");
    assert!(r.contains("`kill 810001`"), "{r}");
    assert!(r.contains("compare each command line and parent"), "{r}");
    assert!(
        r.contains("never stop one you cannot show you started"),
        "{r}"
    );
    assert!(v.unread.join("\n").is_empty() || !v.unread.join("\n").contains("809304"));
}
