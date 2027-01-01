use super::*;

/// The words every build before 8b3c69ff0 gave a release up on with when
/// another row of the ledger named the same checkout, ended or not. No build
/// since refuses on that rule; an open holder now keeps the checkout and lets
/// the release through (`CheckoutReturn::KeptForOpenRun`).
pub const RETIRED_HOLDER_REFUSAL: &str =
    "in the ledger, so the checkout stays for it, as the sweep keeps it";

/// The ending a decided refusal wrote, taken back with it: `run release` and a
/// start's re-arm both write `{CLEAR_REFUSAL}, {ENDING_TAKEN_BACK}`, so the two
/// cannot drift apart.
const ENDING_TAKEN_BACK: &str =
    "ended_by = CASE WHEN refusal_wrote_ending = 1 THEN NULL ELSE ended_by END,
        ended_reason = CASE WHEN refusal_wrote_ending = 1 THEN NULL ELSE ended_reason END,
        refusal_wrote_ending = NULL";

/// A release a daemon start took back from given-up.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rearmed {
    pub run_id: String,
    /// The run the refusal said held the checkout, where its words name one.
    pub holder: Option<String>,
    /// The refusal as it was written, kept for the line that names it.
    pub refusal: String,
}

/// The run a retired holder refusal names: `…: run <id> still holds …`.
fn named_holder(refusal: &str) -> Option<String> {
    let (before, _) = refusal.split_once(" still holds ")?;
    let (_, holder) = before.rsplit_once(": run ")?;
    Some(holder.trim().to_string()).filter(|h| !h.is_empty())
}

impl Ledger {
    pub fn mark_session_terminal_observed(&self, run_id: &str) -> Result<()> {
        self.stamp("session_terminal_at", run_id)
    }

    /// Record that the run no longer holds a checkout it owes back, and which
    /// of the two ways that came about.
    ///
    /// The one writer of both columns, so the pair cannot drift: `Gone` stamps
    /// `worktree_gone_at` as well, and `MainWorkingTreeKept` and
    /// `KeptForOpenRun` deliberately do not — the checkout is standing right
    /// there and a row saying otherwise is the state lying (ISS-1193).
    pub fn mark_checkout_returned_observed(&self, run_id: &str, how: CheckoutReturn) -> Result<()> {
        self.conn
            .execute(
                "UPDATE runs SET released_as = ?2 WHERE run_id = ?1 AND released_as IS NULL",
                params![run_id, how.wire()],
            )
            .map_err(sql_err)?;
        if how == CheckoutReturn::Gone {
            self.stamp("worktree_gone_at", run_id)?;
        }
        Ok(())
    }

    /// Record that core refused this run's close as malformed and will refuse
    /// it again unchanged, so the sweep stops sending it. A mark of its own: it
    /// is not `session_terminal_at`, which says core closed the session.
    pub fn mark_close_refused(&self, run_id: &str, refusal: &str) -> Result<()> {
        self.conn
            .execute(
                "UPDATE runs SET close_refused_at = ?2, close_refusal = ?3
                 WHERE run_id = ?1 AND close_refused_at IS NULL",
                params![run_id, now(), refusal],
            )
            .map_err(sql_err)?;
        Ok(())
    }

    /// Record that core would not open this run's session because something holds its
    /// issues. The first call marks it; later calls only move the retry clock, so the
    /// refusal is named once and the next try waits `SESSION_RETRY_MS` from `at`.
    pub fn mark_session_refused(&self, run_id: &str, refusal: &str, at: i64) -> Result<()> {
        self.conn
            .execute(
                "UPDATE runs SET session_refused_at = COALESCE(session_refused_at, ?2),
                                 session_refusal = ?3, session_retry_at = ?2
                 WHERE run_id = ?1 AND session_id IS NULL",
                params![run_id, at, refusal],
            )
            .map_err(sql_err)?;
        Ok(())
    }

    pub(crate) fn stamp(&self, column: &str, run_id: &str) -> Result<()> {
        debug_assert!(matches!(column, "session_terminal_at" | "worktree_gone_at"));
        self.conn
            .execute(
                &format!("UPDATE runs SET {column} = ?2 WHERE run_id = ?1 AND {column} IS NULL"),
                params![run_id, now()],
            )
            .map_err(sql_err)?;
        Ok(())
    }

    pub fn mark_lease_returned_observed(&self, run_id: &str, issue_key: &str) -> Result<()> {
        self.conn
            .execute(
                "UPDATE run_issues SET lease_returned_at = ?3
                 WHERE run_id = ?1 AND issue_key = ?2 AND lease_returned_at IS NULL",
                params![run_id, issue_key, now()],
            )
            .map_err(sql_err)?;
        Ok(())
    }

    /// Close a run on the record, with who ended it and why.
    /// Record that this run's release was refused, and answer WHEN the streak
    /// it belongs to began — which is this refusal's own stamp where it is the
    /// first, and the earlier one where it is not.
    ///
    /// The stamp is in the ledger rather than in the daemon's memory so that a
    /// restart inside the window resumes the refusal's age instead of starting
    /// it again, which is how a run kept its leases across restarts for as long
    /// as the box lived.
    ///
    /// A stamp LATER than the clock now reading it is a clock that moved
    /// backwards — ntp correcting a box that booted with a bad RTC is the
    /// ordinary way — and it is pulled back to now rather than kept. Kept, it
    /// would put the end of the window that many seconds further away every
    /// sweep until the clock caught up. The other direction is left alone: a
    /// clock jumping FORWARD past the window decides the refusal early, and
    /// early is the safe end of that trade — the leases come back and the
    /// checkout is untouched.
    ///
    /// Neither of those is what makes the window END, though, because a clock
    /// corrected backwards again and again is a clock that can hold any
    /// deadline off for ever. The attempt count is: it only ever goes up, no
    /// correction reaches it, and it is what decides a refusal on a box whose
    /// clock cannot be trusted at all.
    pub fn note_release_refusal(&mut self, run_id: &str, why: &str, at: i64) -> Result<Refusal> {
        self.conn
            .execute(
                "UPDATE runs SET release_refusal = ?2,
                        release_refused_at = MIN(COALESCE(release_refused_at, ?3), ?3),
                        release_attempts = release_attempts + 1
                  WHERE run_id = ?1",
                params![run_id, why, at],
            )
            .map_err(sql_err)?;
        let row: Option<(Option<i64>, i64)> = self
            .conn
            .query_row(
                "SELECT release_refused_at, release_attempts FROM runs WHERE run_id = ?1",
                params![run_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(sql_err)?;
        let (since, attempts) = row.unwrap_or((Some(at), 1));
        let since = since.unwrap_or(at);
        Ok(Refusal {
            since,
            attempts,
            opened_the_streak: attempts <= 1,
        })
    }

    /// Say this refusal is one no retry gets past, and end the run over it,
    /// where nothing ended it before. An ending already on the row stands, as
    /// [`Ledger::end_run`] keeps it: a master's `run close` whose release is
    /// then refused is still the master's (ISS-1312 criterion 74).
    /// `refusal_wrote_ending` says which of the two it was, so a retraction
    /// takes back only an ending this decision wrote.
    ///
    /// One transaction, because the two halves are one decision: a box that
    /// stopped between them would come back holding a run that no sweep picks
    /// up — `release_terminal_at` takes it off the release path — and that no
    /// sweep finishes either, because `ended_by` is still unset. That is a
    /// wedged run again, wearing the mark that was meant to end one.
    pub fn conclude_release_refusal(
        &mut self,
        run_id: &str,
        at: i64,
        ended_by: &str,
        reason: &str,
    ) -> Result<()> {
        let tx = self.conn.transaction().map_err(sql_err)?;
        tx.execute(
            "UPDATE runs SET release_terminal_at = ?2, work = 'done', incarnation = 'exited',
                    refusal_wrote_ending = CASE WHEN ended_by IS NULL THEN 1 ELSE 0 END,
                    ended_reason = CASE WHEN ended_by IS NULL THEN ?4 ELSE ended_reason END,
                    ended_by = COALESCE(ended_by, ?3)
              WHERE run_id = ?1",
            params![run_id, at, ended_by, reason],
        )
        .map_err(sql_err)?;
        tx.commit().map_err(sql_err)?;
        Ok(())
    }

    /// Say a standing refusal was overtaken by the world rather than decided,
    /// and answer whether there was one to settle.
    ///
    /// A refusal is decided by [`Ledger::conclude_release_refusal`] when the
    /// same refusal is taken again past its window or its attempt bound. It is
    /// forgotten by [`Ledger::forget_release_refusal`] when a later release
    /// gets through. Neither fires when the thing the refusal was about stops
    /// being true on its own — a master pruning the worktree a minute after the
    /// release was refused over it, which is `f0c38b4e` — and the row then
    /// keeps `release_refused_at` with a null `release_terminal_at` for ever,
    /// so the ledger reports a refusal that was never decided and the question
    /// "which runs are stranded" has no answer from the row (ISS-1242).
    ///
    /// `release_refusal` is kept verbatim, because what was refused is still
    /// the fact and an operator reading the row is owed it. The ending is left
    /// alone too: another path may already have written one, and this verb
    /// has no ending of its own to give.
    pub fn settle_release_refusal(&mut self, run_id: &str, at: i64) -> Result<bool> {
        let n = self
            .conn
            .execute(
                "UPDATE runs SET release_terminal_at = ?2, refusal_wrote_ending = 0
                  WHERE run_id = ?1
                    AND release_refused_at IS NOT NULL
                    AND release_terminal_at IS NULL",
                params![run_id, at],
            )
            .map_err(sql_err)?;
        Ok(n == 1)
    }

    /// Re-arm every release given up on over [`RETIRED_HOLDER_REFUSAL`], once
    /// per run, and answer which.
    ///
    /// Builds before 8b3c69ff0 refused a release while any other row named the
    /// same checkout, ended rows included, and decided the refusal final once
    /// it had stood its window. That rule is gone, but a decided refusal is
    /// one no sweep selects again (`unclosed_runs`), so every row decided under
    /// it stayed given up on after the upgrade: 25 on one box, across five
    /// projects, holding a master in its drain until each was re-armed by
    /// hand. Taking such a decision back is what `run release` does
    /// ([`Ledger::retract_release_refusal`]), so this is that verb applied to
    /// the rows whose refusal no build can make any more. `release_rearmed_at`
    /// is what makes it once: a row re-armed and given up on again, for
    /// another reason, is the new refusal's to decide.
    pub fn rearm_retired_holder_refusals(&mut self, at: i64) -> Result<Vec<Rearmed>> {
        let tx = self.conn.transaction().map_err(sql_err)?;
        let rows: Vec<(String, String)> = {
            let mut stmt = tx
                .prepare(
                    "SELECT run_id, release_refusal FROM runs
                      WHERE release_terminal_at IS NOT NULL AND released_as IS NULL
                        AND release_rearmed_at IS NULL
                        AND instr(release_refusal, ?1) > 0
                      ORDER BY created_at",
                )
                .map_err(sql_err)?;
            let rows = stmt
                .query_map(params![RETIRED_HOLDER_REFUSAL], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })
                .map_err(sql_err)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(sql_err)?
        };
        for (run_id, _) in &rows {
            tx.execute(
                &format!(
                    "UPDATE runs SET {CLEAR_REFUSAL}, {ENDING_TAKEN_BACK}, release_rearmed_at = ?2
                      WHERE run_id = ?1"
                ),
                params![run_id, at],
            )
            .map_err(sql_err)?;
        }
        tx.commit().map_err(sql_err)?;
        Ok(rows
            .into_iter()
            .map(|(run_id, refusal)| Rearmed {
                holder: named_holder(&refusal),
                run_id,
                refusal,
            })
            .collect())
    }

    /// How many releases a daemon start has re-armed, for `status`.
    pub fn rearmed_release_refusals(&self) -> Result<i64> {
        self.conn
            .query_row(
                "SELECT COUNT(*) FROM runs WHERE release_rearmed_at IS NOT NULL",
                [],
                |row| row.get(0),
            )
            .map_err(sql_err)
    }

    /// Forget a refusal a release got past. The run's own ending, if it has
    /// one, is not this verb's business: a release that succeeded ended the run
    /// on purpose.
    pub fn forget_release_refusal(&mut self, run_id: &str) -> Result<()> {
        self.conn
            .execute(
                &format!("UPDATE runs SET {CLEAR_REFUSAL} WHERE run_id = ?1"),
                params![run_id],
            )
            .map_err(sql_err)?;
        Ok(())
    }

    /// Take back the decision that a run's release could not be made, so the
    /// next sweep attempts it again. Answers whether there was one to take back.
    ///
    /// The ending goes with it, in the same transaction, where the decision
    /// wrote it, because it was PART of that decision. Left in place it would
    /// say the run is over while its release is owed again — and
    /// `held_worktrees` reads exactly that to decide what the reaper may not
    /// touch, so the checkout being kept for the retry would stop being kept
    /// the moment an operator asked for one. An ending the decision found on
    /// the row, such as a master's `run close`, is not the decision's to take
    /// back, and the run returns to the state it was in before its release was
    /// refused (ISS-1312 criterion 74).
    pub fn retract_release_refusal(&mut self, run_id: &str) -> Result<bool> {
        let tx = self.conn.transaction().map_err(sql_err)?;
        let n = tx
            .execute(
                &format!(
                    "UPDATE runs SET {CLEAR_REFUSAL}, {ENDING_TAKEN_BACK}
                      WHERE run_id = ?1
                        AND (release_refused_at IS NOT NULL OR release_terminal_at IS NOT NULL)"
                ),
                params![run_id],
            )
            .map_err(sql_err)?;
        tx.commit().map_err(sql_err)?;
        Ok(n == 1)
    }
}

#[cfg(test)]
mod rearm_tests {
    use super::*;

    fn given_up(led: &mut Ledger, run_id: &str, why: &str) {
        led.create_run_group(NewRun {
            run_id: run_id.into(),
            project_id: "proj-1".into(),
            master_session_id: "master-1".into(),
            worktree_path: "/w/iss-71".into(),
            boot_id: "boot-1".into(),
            issue_keys: vec![format!("ISS-{run_id}")],
            role: None,
            requirements: Vec::new(),
            request: None,
            name: None,
            worktree_origin: TreeOrigin::Created,
            worktree_base: None,
            tree_project: None,
        })
        .unwrap();
        led.note_release_refusal(run_id, why, 100).unwrap();
        led.conclude_release_refusal(run_id, 400, "recovery", why)
            .unwrap();
    }

    /// Only a refusal in the retired rule's words is re-armed, its holder is
    /// read off them, and its ending is taken back where the decision wrote
    /// it. A release given up on for any other reason stays given up on: that
    /// refusal is still one this build makes.
    #[test]
    fn a_start_re_arms_only_the_retired_holder_refusal_and_reads_its_holder() {
        let mut led = Ledger::from_conn(Connection::open_in_memory().unwrap()).unwrap();
        given_up(
            &mut led,
            "r1",
            &format!(
                "refusing to Abandon run r1: run r2-holder still holds /w/iss-71 {RETIRED_HOLDER_REFUSAL} — nothing was preserved, pushed or removed"
            ),
        );
        given_up(
            &mut led,
            "r3",
            "refusing to Abandon run r3: 2 commit(s) in /w/iss-71 are named by this checkout and by nothing else",
        );

        let rearmed = led.rearm_retired_holder_refusals(500).unwrap();
        assert_eq!(rearmed.len(), 1, "{rearmed:?}");
        assert_eq!(rearmed[0].run_id, "r1");
        assert_eq!(rearmed[0].holder.as_deref(), Some("r2-holder"));
        let r1 = led.run("r1").unwrap().unwrap();
        assert_eq!(
            (r1.release_terminal_at, r1.release_refusal, r1.ended_by),
            (None, None, None),
            "the decision and the ending it wrote are not taken back"
        );
        let r3 = led.run("r3").unwrap().unwrap();
        assert!(
            r3.release_terminal_at.is_some(),
            "another refusal was re-armed"
        );
        assert_eq!(led.rearmed_release_refusals().unwrap(), 1);
        assert!(led.rearm_retired_holder_refusals(600).unwrap().is_empty());
    }
}
