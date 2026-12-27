use super::*;

/// The builder a scope was last declared for: what the master reads before it dispatches
/// (ISS-1637). A scope builder lives while work in its scope keeps coming, so it is the latest
/// run's agent whether that run is open or ended: a finished builder is resumed, not replaced.
#[derive(Debug, Clone)]
pub struct ScopeBuilder {
    pub agent_id: String,
    /// The latest run of the scope this builder answered to.
    pub run: Run,
    /// Whether that run is still open: the builder is working it.
    pub running: bool,
    /// Every issue the builder took in this scope, oldest first.
    pub issues: Vec<String>,
}

impl Ledger {
    /// The open run `agent_id` answers to, if one.
    pub(crate) fn open_run_of_agent(
        tx: &rusqlite::Transaction<'_>,
        agent_id: &str,
    ) -> Result<Option<String>> {
        tx.query_row(
            "SELECT run_id FROM runs WHERE agent_id = ?1 AND ended_by IS NULL LIMIT 1",
            params![agent_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(sql_err)
    }

    /// The builder of `scope` in `project_id` (any project where none is given): the agent bound
    /// to its latest run, with every issue that agent took in the scope. `None` where no run was
    /// declared for the scope, or the latest was never bound to an agent.
    pub fn scope_builder(
        &self,
        project_id: Option<&str>,
        scope: &str,
    ) -> Result<Option<ScopeBuilder>> {
        let run = self
            .conn
            .query_row(
                &format!(
                    "{SELECT_RUN} WHERE scope = ?1 AND agent_id IS NOT NULL
                       AND (?2 IS NULL OR project_id = ?2)
                     ORDER BY created_at DESC, rowid DESC LIMIT 1"
                ),
                params![scope, project_id],
                map_run,
            )
            .optional()
            .map_err(sql_err)?;
        let Some(mut run) = run else { return Ok(None) };
        let Some(agent_id) = run.agent_id.clone() else {
            return Ok(None);
        };
        // a run bound at declaration has heard no start yet: the builder writes one transcript
        // across its runs, so the latest any of them heard is where its idle and context are read
        if run.agent_transcript.is_none() {
            run.agent_transcript = self
                .conn
                .query_row(
                    "SELECT agent_transcript FROM runs WHERE agent_id = ?1
                       AND agent_transcript IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1",
                    params![agent_id],
                    |row| row.get::<_, String>(0),
                )
                .optional()
                .map_err(sql_err)?;
        }
        let mut stmt = self
            .conn
            .prepare(
                "SELECT i.issue_key FROM run_issues i JOIN runs r ON r.run_id = i.run_id
                  WHERE r.scope = ?1 AND r.agent_id = ?2 ORDER BY r.created_at, r.rowid",
            )
            .map_err(sql_err)?;
        let issues = stmt
            .query_map(params![scope, agent_id], |row| row.get::<_, String>(0))
            .map_err(sql_err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(sql_err)?;
        let running = run.ended_by.is_none();
        Ok(Some(ScopeBuilder {
            agent_id,
            run,
            running,
            issues,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(id: &str, issue: &str) -> NewRun {
        NewRun {
            run_id: id.into(),
            project_id: "proj-1".into(),
            master_session_id: "master-a".into(),
            worktree_path: format!("/w/{id}").into(),
            boot_id: "boot-1".into(),
            issue_keys: vec![issue.into()],
            role: None,
            requirement: None,
            name: None,
            worktree_origin: TreeOrigin::Created,
            worktree_base: None,
        }
    }

    fn ledger() -> Ledger {
        Ledger::from_conn(Connection::open_in_memory().unwrap()).unwrap()
    }

    /// Criterion 1 and 2: two issues of one scope are served by one builder, and the scope
    /// answers with that builder, running or finished, with both issues.
    #[test]
    fn one_builder_serves_two_issues_of_a_scope_and_the_scope_names_it() {
        let mut led = ledger();
        assert!(led
            .scope_builder(Some("proj-1"), "execution")
            .unwrap()
            .is_none());
        led.create_run_for(run("r1", "ISS-1"), Some("execution"), None)
            .unwrap();
        // not yet bound to an agent: nobody owns the scope
        assert!(led
            .scope_builder(Some("proj-1"), "execution")
            .unwrap()
            .is_none());
        assert!(led.bind_agent("r1", "agent-x").unwrap());
        let owner = led
            .scope_builder(Some("proj-1"), "execution")
            .unwrap()
            .unwrap();
        assert_eq!((owner.agent_id.as_str(), owner.running), ("agent-x", true));
        led.note_subagent_started("r1", 1, Some("/t/agent-x.jsonl"))
            .unwrap();

        // the builder finishes its first issue; a related one arrives and is handed to it
        led.end_run("r1", "master", "done").unwrap();
        let owner = led
            .scope_builder(Some("proj-1"), "execution")
            .unwrap()
            .unwrap();
        assert!(!owner.running, "a finished builder still owns its scope");
        led.create_run_for(run("r2", "ISS-2"), Some("execution"), Some("agent-x"))
            .unwrap();
        let owner = led
            .scope_builder(Some("proj-1"), "execution")
            .unwrap()
            .unwrap();
        assert_eq!(owner.agent_id, "agent-x");
        assert_eq!(owner.issues, vec!["ISS-1", "ISS-2"]);
        assert!(owner.running);
        // bound at declaration, the run has heard no start: its idle and context read where the
        // builder writes, from the run that did
        assert_eq!(
            owner.run.agent_transcript.as_deref(),
            Some("/t/agent-x.jsonl")
        );
        // another scope, and another project's same-named scope, are not this builder's
        assert!(led
            .scope_builder(Some("proj-1"), "platform")
            .unwrap()
            .is_none());
        assert!(led
            .scope_builder(Some("proj-2"), "execution")
            .unwrap()
            .is_none());
    }

    /// Criterion 6: one builder resumed with two issues in turn binds both runs, with no Agent
    /// dispatch between, and an unbound declaration left standing blocks neither.
    #[test]
    fn resuming_one_builder_with_two_issues_binds_both_runs_beside_an_unbound_one() {
        let mut led = ledger();
        // a declaration waiting for a dispatch that has not come
        led.create_run_group(run("waiting", "ISS-9")).unwrap();
        assert_eq!(
            led.unbound_run_for_master("master-a", "boot-1")
                .unwrap()
                .unwrap()
                .run_id,
            "waiting"
        );
        // the plain way still refuses a second declaration while one waits
        let refused = led
            .create_run_group(run("blocked", "ISS-8"))
            .unwrap_err()
            .to_string();
        assert!(
            refused.contains("no subagent has bound it yet"),
            "{refused}"
        );

        led.create_run_for(run("t1", "ISS-1"), Some("web"), Some("builder"))
            .unwrap();
        assert_eq!(led.run_for_agent("builder").unwrap().unwrap().run_id, "t1");
        let busy = led
            .create_run_for(run("t2", "ISS-2"), Some("web"), Some("builder"))
            .unwrap_err()
            .to_string();
        assert!(
            busy.contains("subagent builder still answers to open run t1"),
            "{busy}"
        );
        led.end_run("t1", "master", "done").unwrap();
        led.create_run_for(run("t2", "ISS-2"), Some("web"), Some("builder"))
            .unwrap();
        assert_eq!(led.run_for_agent("builder").unwrap().unwrap().run_id, "t2");
        // the waiting declaration is still the only unbound one
        assert_eq!(
            led.unbound_run_for_master("master-a", "boot-1")
                .unwrap()
                .unwrap()
                .run_id,
            "waiting"
        );
    }

    /// ISS-2329: a batch's judge is one run over all its issues, and once it ends the master's
    /// next builder is declared with no other judge declaration to find or close.
    #[test]
    fn one_judge_run_over_a_batch_leaves_nothing_behind_to_block_the_next_builder() {
        let mut led = ledger();
        let batch: Vec<String> = (1..=7).map(|n| format!("ISS-{n}")).collect();
        let judge = NewRun {
            issue_keys: batch.clone(),
            role: Some("qa".into()),
            ..run("judge", "ISS-1")
        };
        assert_eq!(led.create_run_group(judge).unwrap().run_id, "judge");
        assert_eq!(led.run("judge").unwrap().unwrap().run_id, "judge");
        led.bind_agent("judge", "judge-agent").unwrap();
        led.end_run("judge", "master", "judged").unwrap();
        led.create_run_group(run("next", "ISS-8")).unwrap();
        assert_eq!(
            led.unbound_run_for_master("master-a", "boot-1")
                .unwrap()
                .unwrap()
                .run_id,
            "next"
        );
    }
}
