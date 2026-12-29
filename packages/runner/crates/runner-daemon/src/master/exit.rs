use super::*;

pub(crate) async fn supervise(
    client: &CoreClient,
    masters: &Arc<Masters>,
    tokens: Option<&session_tokens::SessionTokens>,
    project_id: &str,
    slug: &str,
) {
    let Some((session_id, name)) = masters.get(project_id) else {
        return;
    };

    // The reading recovery takes of the same session (ISS-1312 criteria 45 and
    // 46). A roster nobody could read is no answer, and closing on it ends a
    // master that may be running and makes recovery read its runs as having no
    // master at all.
    let read = recovery_ports::pane_presence(&name).await;
    let unanswered = read == recovery::MasterPresence::Unanswered;
    if masters.note_unanswered(project_id, unanswered) && unanswered {
        tracing::warn!(
            "[master] {slug}: the roster could not be read for resident session {name}, so its core session is left open and it stays this project's master until it is"
        );
    }
    if read == recovery::MasterPresence::Alive {
        if let Some(n) = masters.outlived(project_id) {
            let line = pane_exit::ended(slug, &name, n, pane_exit::Ended::StayedUp);
            tracing::info!("{line}");
        }
    }
    if read == recovery::MasterPresence::Gone {
        // Why the pane is gone, from what it printed after this box placed
        // it, said in the one line that says it is gone (ISS-1343). A pane
        // resuming a conversation Claude Code runs as a background session
        // exits at once saying so, and placing another only repeats that.
        let placed = masters.take_placed(project_id);
        let lived = placed.as_ref().map(|p| p.at.elapsed());
        // What the session printed before it ended, kept where the exit is
        // classified from: `claude logs` of its background session. Where
        // that cannot be read, the session's own transcript and Claude Code's
        // daemon log say how it ended (ISS-2284 c92).
        let session = resident::session_named(&name).await;
        let logs = match (&placed, &session) {
            (
                Some(PlacedPane {
                    output: Some((path, _)),
                    ..
                }),
                Ok(s),
            ) => resident::keep_logs(s, path).await,
            (Some(PlacedPane { output: None, .. }), _) => {
                Err("the pane was placed with no transcript to keep them in".into())
            }
            (None, _) => Err("this daemon holds no placement mark for the pane".into()),
            (_, Err(e)) => Err(e.clone()),
        };
        if let Err(e) = &logs {
            tracing::warn!("[master] {slug}: {name}'s last output was not kept: {e}");
        }
        let claude_dir = bg_session::claude_dir();
        let exit = exit_for(
            placed.as_ref(),
            logs,
            session.as_ref().ok(),
            claude_dir.as_deref(),
        );
        let counted = masters.count_exit(project_id, lived, &exit);
        if let Some(n) = counted.ended {
            let how = match counted.in_a_row {
                0 => pane_exit::Ended::NotEarly(lived),
                _ => pane_exit::Ended::OtherReason,
            };
            let line = pane_exit::ended(slug, &name, n, how);
            tracing::info!("{line}");
        }
        let in_a_row = counted.in_a_row;
        match pane_exit::journal(slug, &name, lived, &exit, in_a_row) {
            pane_exit::Say::Warn(line) => tracing::warn!("{line}"),
            pane_exit::Say::Error(line) => tracing::error!("{line}"),
            pane_exit::Say::Quiet(line) => tracing::debug!("{line}"),
        }
        if let pane_exit::Exit::Elsewhere {
            conversation,
            short,
        } = &exit
        {
            masters.note_elsewhere(project_id, conversation.clone(), short.clone());
        }
        if !kept_kill(slug, &name, placed.as_ref()) {
            record_exit(slug, &name, lived, in_a_row, exit);
        }
        end_master(
            client,
            masters,
            tokens,
            project_id,
            &session_id,
            "terminal session vanished",
        )
        .await;
    }
}

/// Why the pane `placed` is gone. `logs` is whether `claude logs` of its
/// session was kept into its transcript; `session` is its roster entry and
/// `claude_dir` Claude Code's config directory, where its own records are.
pub(crate) fn exit_for(
    placed: Option<&PlacedPane>,
    logs: Result<(), String>,
    session: Option<&bg_session::BgSession>,
    claude_dir: Option<&std::path::Path>,
) -> pane_exit::Exit {
    let printed = |placed: Option<&PlacedPane>| match placed {
        None => pane_exit::Exit::not_placed(),
        Some(PlacedPane { output: None, .. }) => pane_exit::Exit::no_transcript(),
        Some(PlacedPane {
            output: Some((path, from)),
            ..
        }) => pane_exit::classify(path, *from),
    };
    let why_not = match logs {
        Ok(()) => return printed(placed),
        Err(e) => e,
    };
    let (Some(s), Some(dir)) = (session, claude_dir) else {
        return printed(placed);
    };
    let Some(cwd) = s.cwd.as_deref() else {
        return printed(placed);
    };
    match runner_core::session_end::from_session(dir, cwd, &s.session_id, s.id.as_deref()) {
        Ok(end) => pane_exit::Exit::Session { end, logs: why_not },
        Err(read) => match printed(placed) {
            pane_exit::Exit::Silent | pane_exit::Exit::Unread { .. } => pane_exit::Exit::Unread {
                why: format!(
                    "`claude logs` was not read ({why_not}) and neither was the session's own transcript ({read})"
                ),
            },
            other => other,
        },
    }
}

/// Whether the last exit kept for `slug` is a kill of `name` since its
/// placement — a person's `forge-runner master kill` — which says who ended it
/// and so stays the record over this sweep's own read of it gone.
fn kept_kill(slug: &str, name: &str, placed: Option<&PlacedPane>) -> bool {
    let Ok(dir) = runner_platform::config::master_dir(slug) else {
        return false;
    };
    // an adopted pane has no placement to date the kill against: a kill kept
    // within the last sweeps is this one's
    let since = placed.map_or(master_limit::now_unix() - 600, |p| p.at_ms / 1000);
    match pane_exit::read(&dir) {
        pane_exit::Found::Record(r) if r.kill_of(name, since) => {
            tracing::info!("[master] {slug}: {name} was ended by hand: {}", r.exit);
            true
        }
        _ => false,
    }
}

/// Keep `exit` where `forge-runner master status` reads it, saying so where it
/// cannot be kept.
pub(crate) fn record_exit(
    slug: &str,
    name: &str,
    lived: Option<Duration>,
    in_a_row: u32,
    exit: pane_exit::Exit,
) {
    let dir = runner_platform::config::master_dir(slug).map_err(|e| e.to_string());
    keep_exit(slug, name, dir, &exit_record(name, lived, in_a_row, exit));
}

/// A pane this box ended itself, kept as its last exit with who and why (ISS-2284 c92).
pub(crate) fn record_killed(
    masters: &Masters,
    project_id: &str,
    slug: &str,
    name: &str,
    why: &str,
) {
    let lived = masters.placed_lived(project_id);
    let dir = runner_platform::config::master_dir(slug).map_err(|e| e.to_string());
    let record = pane_exit::Record::killed(
        name,
        "this box's runner daemon",
        why,
        lived.map(|l| l.as_secs()),
        master_limit::now_unix(),
    );
    keep_exit(slug, name, dir, &record);
}

/// A pane core retired, kept as its last exit so `master status` never reads
/// the exit before it as this one (ISS-1098). Not an early exit: core ended it.
pub(crate) fn record_retired(
    masters: &Masters,
    project_id: &str,
    slug: &str,
    name: &str,
    because: &str,
) {
    let dir = runner_platform::config::master_dir(slug).map_err(|e| e.to_string());
    keep_exit(
        slug,
        name,
        dir,
        &retired_record(masters, project_id, name, because),
    );
}

fn retired_record(
    masters: &Masters,
    project_id: &str,
    name: &str,
    because: &str,
) -> pane_exit::Record {
    let lived = masters.take_placed(project_id).map(|p| p.at.elapsed());
    let exit = pane_exit::Exit::Retired {
        because: because.to_string(),
    };
    exit_record(name, lived, 0, exit)
}

fn exit_record(
    name: &str,
    lived: Option<Duration>,
    in_a_row: u32,
    exit: pane_exit::Exit,
) -> pane_exit::Record {
    pane_exit::Record {
        pane: name.to_string(),
        read_gone_at: master_limit::now_unix(),
        lived_secs: lived.map(|l| l.as_secs()),
        in_a_row,
        exit,
    }
}

pub(super) fn keep_exit(
    slug: &str,
    name: &str,
    dir: Result<std::path::PathBuf, String>,
    record: &pane_exit::Record,
) {
    let written = dir.and_then(|dir| {
        pane_exit::write(&dir, record).map_err(|e| format!("{}: {e}", dir.display()))
    });
    if let Err(e) = written {
        tracing::warn!(
            "[master] {slug}: could not keep why {name} exited ({e}), so `forge-runner master status {slug}` cannot say it"
        );
    }
}

pub(crate) async fn end_master(
    client: &CoreClient,
    masters: &Arc<Masters>,
    tokens: Option<&session_tokens::SessionTokens>,
    project_id: &str,
    session_id: &str,
    reason: &str,
) {
    if let Err(e) = master_api::close(client, session_id, reason).await {
        tracing::warn!("[master] could not close session {session_id}: {e}");
    }
    if let Some(store) = tokens {
        store.retire(session_id);
        // The pane's own entry names the session it was placed under, which
        // is not this one where core moved the pane since (ISS-1316).
        if let Some((_, pane)) = masters.get(project_id) {
            store.retire_pane(project_id, &pane);
        }
    }
    masters.forget(project_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ISS-1098, 2026-11-07: core retired sidpeak's pane at 09:30:14Z and
    /// `master status` read "read gone 2d ago, 9607s after it was placed",
    /// the exit before it, because a retirement kept nothing.
    #[test]
    fn a_retired_pane_is_kept_as_its_last_exit_over_the_one_before() {
        let dir = std::env::temp_dir().join(format!("forge-retired-{}", uuid::Uuid::new_v4()));
        let mut older = exit_record(
            "forge-master-sidpeak",
            Some(Duration::from_secs(9607)),
            0,
            pane_exit::Exit::Silent,
        );
        older.read_gone_at -= 2 * 86_400;
        pane_exit::write(&dir, &older).expect("write the older exit");

        let masters = Masters::new();
        masters.note_placed("p1", None);
        let record = retired_record(
            &masters,
            "p1",
            "forge-master-sidpeak",
            "idle, children done",
        );
        keep_exit("sidpeak", "forge-master-sidpeak", Ok(dir.clone()), &record);

        let found = pane_exit::read(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        let pane_exit::Found::Record(kept) = found else {
            panic!("no last exit kept");
        };
        assert_eq!(
            kept.exit,
            pane_exit::Exit::Retired {
                because: "idle, children done".into()
            }
        );
        assert!(
            kept.read_gone_at > older.read_gone_at,
            "the retirement is not the newest exit"
        );
        assert!(
            kept.lived_secs.is_some_and(|s| s < 60),
            "it lived {:?}",
            kept.lived_secs
        );
        assert_eq!(kept.in_a_row, 0, "a retirement counted as an early exit");
        assert!(
            kept.exit.to_string().contains("core retired it"),
            "{}",
            kept.exit
        );
    }

    /// ISS-2284 c92, 2026-12-29: forge-master-galewshot's last turn ended at
    /// 14:34:31Z, Claude Code's daemon retired it at 15:34:39Z
    /// (`bg retire bbc65476: idle-prompt, idle 60m`), `claude logs` answered
    /// `Couldn't read logs`, and the box recorded that why it exited was not
    /// known.
    #[test]
    fn a_gone_session_whose_logs_fail_is_recorded_idle_ended_from_its_transcript() {
        let root = std::env::temp_dir().join(format!("forge-c92-{}", uuid::Uuid::new_v4()));
        let claude = root.join("claude");
        let cwd = std::path::Path::new("/home/dev/forge/projects/galewshot");
        let sid = "bbc65476-5437-4cca-bb5e-5b70f8815d2b";
        let transcript = runner_core::session_end::transcript_path(&claude, cwd, sid);
        std::fs::create_dir_all(transcript.parent().unwrap()).unwrap();
        let rows = [
            r#"{"type":"assistant","timestamp":"2026-12-29T14:34:25.872Z","message":{"role":"assistant","stop_reason":"end_turn"}}"#.to_string(),
            r#"{"type":"system","subtype":"turn_duration","timestamp":"2026-12-29T14:34:31.607Z"}"#.to_string(),
            r#"{"type":"last-prompt","sessionId":"bbc65476-5437-4cca-bb5e-5b70f8815d2b"}"#.to_string(),
            // startTime 14:28:12.589Z + 3987313 ms = 15:34:39.902Z
            r#"{"type":"cost-state","startTime":1798554492589,"totalDuration":3987313}"#.to_string(),
        ];
        std::fs::write(&transcript, rows.join("\n") + "\n").unwrap();
        std::fs::write(
            claude.join("daemon.log"),
            "[2026-12-29T15:34:39.889Z] [bg] bg retire bbc65476: idle-prompt, idle 60m\n[2026-12-29T15:34:40.374Z] [bg] bg settled bbc65476 (done)\n",
        )
        .unwrap();
        let pane_out = root.join("transcript.log");
        std::fs::write(&pane_out, "").unwrap();
        let placed = PlacedPane {
            at: Instant::now(),
            at_ms: 1_798_554_492_000,
            output: Some((pane_out, 0)),
        };
        let session: bg_session::BgSession = serde_json::from_value(serde_json::json!({
            "id": "bbc65476", "sessionId": sid, "cwd": cwd, "kind": "background",
            "name": "forge-master-galewshot", "status": "idle",
        }))
        .unwrap();

        let exit = exit_for(
            Some(&placed),
            Err("`claude logs` exited exit status 1: Couldn't read logs".into()),
            Some(&session),
            Some(&claude),
        );
        let _ = std::fs::remove_dir_all(&root);

        let pane_exit::Exit::Session { end, logs } = &exit else {
            panic!("not read from the session: {exit}");
        };
        assert_eq!(end.kind, runner_core::session_end::EndKind::IdleEnded);
        assert_eq!(end.last_turn_at, Some(1_798_554_871));
        assert_eq!(end.ended_at, Some(1_798_558_479));
        assert_eq!(end.quiet_secs, Some(3608));
        assert!(logs.contains("Couldn't read logs"), "{logs}");
        let said = exit.to_string();
        assert!(said.contains("idle limit"), "{said}");
        assert!(said.contains("idle-prompt, idle 60m"), "{said}");
    }
}
